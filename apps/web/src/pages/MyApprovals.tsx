/**
 * WHAT: /app/my-approvals, "Waiting for me". One list over what already exists, in two groups: to decide (timesheets, leave,
 * comp-off, corrections, overtime, work from home, HR changes, hiring, workflow steps, ticket sign-offs) and to do (interview
 * feedback, reviews and goals, HR tasks). No new authority: it calls the same decision routes with the same inputs and shares
 * their query keys, so the other pages refresh. What must be read first always opens its own page. Each source loads and fails
 * on its own, and one that is loading or failed is never shown as nothing waiting.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Check, CheckCheck, Inbox, ListTodo, UserCog, X } from "lucide-react";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { PersonAvatar } from "../components/attendance/attendance-ui";
import { HrEmptyState, HrPageHeader, HrTabsList, revealProps } from "../components/people/ui";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Label } from "../components/ui/label";
import { Skeleton } from "../components/ui/skeleton";
import { Tabs, TabsContent, TabsTrigger } from "../components/ui/tabs";
import { Textarea } from "../components/ui/textarea";
import { toast } from "../components/ui/toaster";
import { LeaversLine } from "../components/exit-work/LeaversLine";
import { HrPositionDetailSheet } from "../components/people/HrPositionDetailSheet";
import { useTimesheetDecision } from "../components/useTimesheetDecision";
import { PhoneApprovals } from "../components/phone/team/PhoneApprovals";
import { useTimesheetChoice } from "../components/phone/team/useTimesheetChoice";
import { usePhoneFrame } from "../lib/phone-look";
import { APPROVAL_TYPE_LABELS, approvalFilterTabs, visibleTabs, waitingLabel, type ApprovalDecision as Decision, type ApprovalRow } from "../lib/my-approvals";
import { useApprovalSources } from "../components/useApprovalSources";
import { useTodoSources } from "../components/useTodoSources";
import { useBatchApproval, type BatchApproval } from "../components/useBatchApproval";
import { askFirst, askOnPhone, PhoneAskHost } from "../components/phone/settings/phone-ask";
import { useFaceStatus } from "../lib/use-face-status";
import { timesheetApi } from "../services/api";
import { serverMessage } from "../lib/payroll";
import { buzz } from "../lib/phone-motion";
import { runInBackground } from "../lib/run-in-background";

interface Rejecting {
  name: string;
  decision: Decision;
}

const TEAM_APPROVALS = "/app/attendance/team?view=approvals";

export function MyApprovalsPage() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [rejecting, setRejecting] = useState<Rejecting | null>(null);
  const timesheet = useTimesheetDecision();
  const phone = usePhoneFrame();
  const positionId = params.get("position");

  const decide = useMutation({
    mutationFn: (v: { decision: Decision; verdict: "APPROVE" | "REJECT"; note?: string }) => v.decision.run(v.verdict, v.note),
    onSuccess: (_r, v) => {
      toast.success(`${v.decision.what} ${v.verdict === "APPROVE" ? "approved" : "rejected"}`);
      setRejecting(null);
      buzz(v.verdict === "APPROVE" ? "approved" : "done");
    },
    onError: (err: unknown) => toast.error("Could not record that decision", { description: serverMessage(err, "Try again.") }),
    onSettled: (_r, _e, v) => {
      for (const queryKey of v.decision.refresh) runInBackground(qc.invalidateQueries({ queryKey }));
    }
  });

  const actions = (name: string, decision: Decision) => ({
    approve: () => {
      const go = () => decide.mutate({ decision, verdict: "APPROVE" });
      if (decision.confirm) askOnPhone("Approve this step?", go, { text: decision.confirm.approve, yes: "Approve" });
      else go();
    },
    reject: () => {
      if (!decision.confirm) return setRejecting({ name, decision });
      askFirst("Decline this step?", () => decide.mutate({ decision, verdict: "REJECT" }), { text: decision.confirm.reject, yes: "Decline" });
    }
  });

  const { sources: decisions, leaveOn } = useApprovalSources(actions, timesheet, { listSignOffs: true });
  const todos = useTodoSources();
  const sources = [...decisions, ...todos.sources];
  const face = useFaceStatus().data;
  const tabs = approvalFilterTabs(sources.map((s) => ({ type: s.type, count: s.total })));
  const requested = params.get("type");
  const filter = tabs.find((t) => t.value === requested)?.value ?? "all";
  const shownTabs = visibleTabs(tabs, filter, sources);
  const shown = sources.filter((s) => filter === "all" || s.type === filter);
  // On a computer a timesheet with nothing marked may be chosen too, unless approving one asks who you are. A phone already
  // chooses timesheets its own way.
  const withBatch = (r: ApprovalRow): ApprovalRow =>
    r.type === "timesheet" && !phone && face?.requiredForApproval === false
      ? { ...r, batch: { what: "Timesheet", run: () => timesheetApi.approve(r.key.slice("timesheet-".length)), refresh: [["timesheets"], ["dashboard"]] } }
      : r;
  const rows = shown.flatMap((s) => s.rows).map(withBatch);
  const toDecide = rows.filter((r) => !r.todo);
  const toDo = rows.filter((r) => r.todo);
  const batch = useBatchApproval(toDecide);
  const loading = todos.checking || shown.some((s) => s.loading);
  const failed = shown.filter((s) => s.error);
  const more = shown.filter((s) => s.total > s.rows.length && s.rows.length > 0);
  const busy = decide.isPending || timesheet.isDeciding || batch.running;
  const choice = useTimesheetChoice(rows, timesheet, phone);
  const now = new Date();

  const showType = (v: string) => {
    const next = new URLSearchParams(params);
    if (v === "all") next.delete("type");
    else next.set("type", v);
    setParams(next, { replace: true });
  };
  const dialogs = (
    <>
      {rejecting && <RejectDialog name={rejecting.name} what={rejecting.decision.what} saving={decide.isPending} onClose={() => setRejecting(null)} onReject={(note) => decide.mutate({ decision: rejecting.decision, verdict: "REJECT", note })} />}
      {timesheet.dialogs}
      {choice.dialogs}
      {batch.dialogs}
      <PhoneAskHost />
      {positionId && (
        <HrPositionDetailSheet
          positionId={positionId}
          canHireHere={false}
          onClose={() => {
            const next = new URLSearchParams(params);
            next.delete("position");
            setParams(next, { replace: true });
          }}
        />
      )}
    </>
  );

  const phonePage = phone && (
    <PhoneApprovals
      tabs={shownTabs}
      filter={filter}
      onFilter={showType}
      rows={rows}
      failed={failed}
      loading={loading}
      more={more}
      busy={busy}
      delegateTo={leaveOn ? TEAM_APPROVALS : undefined}
      choice={choice}
      batch={batch}
    />
  );

  // The dialogs stand at one place beside both layouts: turning the phone must not lose a half-written reason.
  return (
    <>
      {phonePage || (
    <div className="@container grid min-w-0 gap-5">
      <HrPageHeader
        title="Waiting for me"
        icon={CheckCheck}
        description="Everything to decide or to do, in one place."
        actions={
          leaveOn ? (
            <Button asChild variant="outline" className="min-h-[44px]">
              <Link to={TEAM_APPROVALS}>
                <UserCog className="mr-1.5 h-4 w-4" aria-hidden="true" />
                Delegate
              </Link>
            </Button>
          ) : undefined
        }
      />
      <LeaversLine />
      <Tabs
        value={filter}
        onValueChange={showType}
        className="grid min-w-0 gap-4"
      >
        <HrTabsList className="h-auto w-full flex-wrap justify-start sm:w-fit">
          {shownTabs.map((t) => (
            <TabsTrigger key={t.value} value={t.value} className="min-h-[44px]">
              {t.value === "hr" ? "HR changes" : t.label}
              <span className="ml-1.5 tabular-nums text-muted-foreground">{t.count}</span>
            </TabsTrigger>
          ))}
        </HrTabsList>
        <TabsContent value={filter} className="mt-0 grid min-w-0 gap-3">
          {failed.map((s) => (
            <div key={s.type} className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/30 p-3">
              <p role="alert" className="min-w-0 break-words text-sm text-destructive">
                {`${APPROVAL_TYPE_LABELS[s.type]}${s.todo ? "" : " requests"} could not be loaded. ${serverMessage(s.error, "")}`.trim()}
              </p>
              <Button variant="outline" className="min-h-[44px]" aria-label={`Try again: ${APPROVAL_TYPE_LABELS[s.type]}`} onClick={s.retry}>Try again</Button>
            </div>
          ))}
          {toDecide.length > 0 && (
            <section aria-label="To decide" className="grid min-w-0 gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">To decide</h2>
                <BatchBar batch={batch} busy={busy} />
              </div>
              <ul className="grid min-w-0 gap-2" aria-label="Waiting for your decision">
                {toDecide.map((r, i) => <Row key={r.key} row={r} at={i} now={now} busy={busy} batch={batch} />)}
              </ul>
            </section>
          )}
          {toDo.length > 0 && (
            <section aria-label="To do" className="grid min-w-0 gap-2">
              <h2 className="flex items-center gap-1.5 text-sm font-semibold">
                <ListTodo className="h-4 w-4" aria-hidden="true" />
                To do
              </h2>
              <ul className="grid min-w-0 gap-2" aria-label="Waiting for you to do">
                {toDo.map((r, i) => <Row key={r.key} row={r} at={i} now={now} busy={busy} />)}
              </ul>
            </section>
          )}
          {loading && (
            <div className="grid gap-2" aria-busy="true" aria-label="Loading what waits for you">
              <Skeleton className="h-20 w-full" />
              <Skeleton className="h-20 w-full" />
            </div>
          )}
          {!loading && failed.length === 0 && rows.length === 0 && <HrEmptyState icon={Inbox} title="Nothing waiting" description="Requests to decide and things to do show up here." />}
          {more.map((s) => (
            <p key={s.type} className="text-sm text-muted-foreground">
              {s.moreNote ?? `Showing ${s.rows.length} of ${s.total} ${APPROVAL_TYPE_LABELS[s.type].toLowerCase()}${s.todo ? "" : " requests"}. `}
              {!s.moreNote && <Link to={s.moreAt} className="focus-ring inline-flex min-h-[44px] items-center font-medium text-primary underline-offset-4 hover:underline">See all</Link>}
            </p>
          ))}
        </TabsContent>
      </Tabs>
    </div>
      )}
      {dialogs}
    </>
  );
}

/** Nothing to choose from, or only one: no bar. */
function BatchBar({ batch, busy }: Readonly<{ batch: BatchApproval; busy: boolean }>) {
  const chosen = batch.selected.size;
  if (chosen === 0 && batch.open.size < 2) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {chosen > 0 && <p role="status" className="text-sm text-muted-foreground">{`${chosen} selected`}</p>}
      {chosen < batch.open.size && (
        <Button variant="outline" className="min-h-[44px]" disabled={busy} onClick={batch.selectAll}>{`Select all ${batch.open.size} with nothing flagged`}</Button>
      )}
      {chosen > 0 && (
        <>
          <Button variant="ghost" className="min-h-[44px]" disabled={busy} onClick={batch.clear}>Clear</Button>
          <Button className="min-h-[44px]" disabled={busy} onClick={batch.approve}>
            <CheckCheck className="mr-1.5 h-4 w-4" aria-hidden="true" />
            {`Approve ${chosen}`}
          </Button>
        </>
      )}
    </div>
  );
}

function Row({ row: r, at, now, busy, batch }: Readonly<{ row: ApprovalRow; at: number; now: Date; busy: boolean; batch?: BatchApproval }>) {
  return (
    <li {...revealProps(at, "grid min-w-0 gap-3 rounded-xl border border-border bg-card p-3 shadow-xs @xl:grid-cols-[minmax(0,1fr)_9rem_minmax(0,1fr)] @xl:items-center @4xl:grid-cols-[minmax(0,1.3fr)_9rem_minmax(0,1fr)_22rem]")}>
      <div className="flex min-w-0 items-center gap-2">
        {batch && batch.open.size > 0 && (
          batch.open.has(r.key) ? (
            <label className="-m-2 grid h-11 w-11 shrink-0 cursor-pointer place-items-center">
              <input type="checkbox" className="focus-ring h-5 w-5 accent-primary" aria-label={`Select ${r.name}, ${r.subject}`} checked={batch.selected.has(r.key)} disabled={busy} onChange={() => batch.toggle(r.key)} />
            </label>
          ) : (
            <span className="-m-2 h-11 w-11 shrink-0" aria-hidden="true" />
          )
        )}
        <PersonAvatar name={r.name} avatarUrl={r.avatarUrl} className="h-8 w-8" />
        <div className="min-w-0">
          <p className="break-words text-sm font-medium">{r.name}</p>
          <p className="break-words text-xs text-muted-foreground">{r.subject}</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 @xl:block">
        <Badge variant="secondary">{APPROVAL_TYPE_LABELS[r.type]}</Badge>
        {r.since && (
          <p className="text-xs text-muted-foreground @xl:mt-1">
            <span className="sr-only">Waiting </span>
            {waitingLabel(r.since, now)}
          </p>
        )}
      </div>
      <p className="min-w-0 break-words text-xs text-muted-foreground">{r.details.filter(Boolean).join(" · ")}</p>
      <div className="flex flex-wrap gap-2 @xl:col-span-full @xl:justify-end @4xl:col-span-1">
        {r.approve && (
          <Button className="min-h-[44px]" disabled={busy} aria-label={`Approve ${r.name}, ${r.subject}`} onClick={r.approve}>
            <Check className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Approve
          </Button>
        )}
        {r.reject && (
          <Button variant="outline" className="min-h-[44px]" disabled={busy} aria-label={`Reject ${r.name}, ${r.subject}`} onClick={r.reject}>
            <X className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Reject
          </Button>
        )}
        {r.open && (
          <Button asChild variant="ghost" className="min-h-[44px]">
            <Link to={r.open} aria-label={`Open ${r.name}, ${r.subject}`}>
              Open
              <ArrowUpRight className="ml-1.5 h-4 w-4" aria-hidden="true" />
            </Link>
          </Button>
        )}
      </div>
    </li>
  );
}

function RejectDialog({ name, what, saving, onClose, onReject }: Readonly<{ name: string; what: string; saving: boolean; onClose: () => void; onReject: (note: string) => void }>) {
  const [note, setNote] = useState("");
  return (
    <Dialog open onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent className="w-[min(95vw,520px)] max-w-none">
        <DialogHeader>
          <DialogTitle>{`Reject ${name}'s ${what.toLowerCase()}`}</DialogTitle>
          <DialogDescription>Say why. They are shown your reason.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-2">
          <Label htmlFor="my-approvals-reason">Reason</Label>
          <Textarea id="my-approvals-reason" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" className="min-h-[44px]" disabled={saving} onClick={onClose}>Cancel</Button>
          <Button variant="destructive" className="min-h-[44px]" disabled={saving || !note.trim()} onClick={() => onReject(note.trim())}>Reject</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
