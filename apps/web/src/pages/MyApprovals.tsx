/**
 * WHAT: /app/my-approvals. One list over the inboxes that already exist (timesheets, leave, comp-off, attendance
 * corrections, overtime, work from home, HR changes, and hiring and position requests). No new authority: it calls the same decision routes with the
 * same inputs and shares their query keys, so the other pages refresh. HR changes always open their own page,
 * because the values must be reviewed first. Each source loads and fails on its own.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Check, CheckCheck, Inbox, UserCog, X } from "lucide-react";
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
import { APPROVAL_TYPE_LABELS, approvalFilterTabs, waitingLabel, type ApprovalDecision as Decision } from "../lib/my-approvals";
import { useApprovalSources } from "../components/useApprovalSources";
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
    approve: () => decide.mutate({ decision, verdict: "APPROVE" }),
    reject: () => setRejecting({ name, decision })
  });

  const { sources, leaveOn } = useApprovalSources(actions, timesheet);
  const tabs = approvalFilterTabs(sources.map((s) => ({ type: s.type, count: s.total })));
  const requested = params.get("type");
  const filter = tabs.find((t) => t.value === requested)?.value ?? "all";
  const shown = sources.filter((s) => filter === "all" || s.type === filter);
  const rows = shown.flatMap((s) => s.rows);
  const loading = shown.some((s) => s.loading);
  const failed = shown.filter((s) => s.error);
  const more = shown.filter((s) => s.total > s.rows.length && s.rows.length > 0);
  const busy = decide.isPending || timesheet.isDeciding;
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
      tabs={tabs}
      filter={filter}
      onFilter={showType}
      rows={rows}
      failed={failed}
      loading={loading}
      more={more}
      busy={busy}
      delegateTo={leaveOn ? TEAM_APPROVALS : undefined}
      choice={choice}
    />
  );

  // The dialogs stand at one place beside both layouts: turning the phone must not lose a half-written reason.
  return (
    <>
      {phonePage || (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader
        title="My approvals"
        icon={CheckCheck}
        description="Everything waiting for your decision, in one place."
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
          {tabs.map((t) => (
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
                {`${APPROVAL_TYPE_LABELS[s.type]} requests could not be loaded. ${serverMessage(s.error, "")}`.trim()}
              </p>
              <Button variant="outline" className="min-h-[44px]" aria-label={`Try again: ${APPROVAL_TYPE_LABELS[s.type]}`} onClick={s.retry}>Try again</Button>
            </div>
          ))}
          {rows.length > 0 && (
            <ul className="grid min-w-0 gap-2" aria-label="Waiting for your decision">
              {rows.map((r, i) => (
                <li key={r.key} {...revealProps(i, "grid min-w-0 gap-3 rounded-xl border border-border bg-card p-3 shadow-xs lg:grid-cols-[minmax(0,1fr)_10rem_minmax(0,1.4fr)_auto] lg:items-center")}>
                  <div className="flex min-w-0 items-center gap-2">
                    <PersonAvatar name={r.name} avatarUrl={r.avatarUrl} className="h-8 w-8" />
                    <div className="min-w-0">
                      <p className="break-words text-sm font-medium">{r.name}</p>
                      <p className="break-words text-xs text-muted-foreground">{r.subject}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 lg:block">
                    <Badge variant="secondary">{APPROVAL_TYPE_LABELS[r.type]}</Badge>
                    <p className="text-xs text-muted-foreground lg:mt-1">
                      <span className="sr-only">Waiting </span>
                      {waitingLabel(r.since, now)}
                    </p>
                  </div>
                  <p className="min-w-0 break-words text-xs text-muted-foreground">{r.details.filter(Boolean).join(" · ")}</p>
                  <div className="flex flex-wrap gap-2 lg:justify-end">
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
              ))}
            </ul>
          )}
          {loading && (
            <div className="grid gap-2" aria-busy="true" aria-label="Loading approvals">
              <Skeleton className="h-20 w-full" />
              <Skeleton className="h-20 w-full" />
            </div>
          )}
          {!loading && failed.length === 0 && rows.length === 0 && <HrEmptyState icon={Inbox} title="Nothing waiting" description="Requests for you to decide show up here." />}
          {more.map((s) => (
            <p key={s.type} className="text-sm text-muted-foreground">
              {`Showing ${s.rows.length} of ${s.total} ${APPROVAL_TYPE_LABELS[s.type].toLowerCase()} requests. `}
              <Link to={s.moreAt} className="focus-ring inline-flex min-h-[44px] items-center font-medium text-primary underline-offset-4 hover:underline">See all</Link>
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
