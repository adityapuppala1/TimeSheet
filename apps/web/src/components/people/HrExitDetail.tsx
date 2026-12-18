/**
 * One exit for HR: facts, the actions for its status, the timeline, F&F, the exit checklist, and a section headed
 * "Confidential: HR only" (the reason and the interview). Writes hide with offboarding off (a banner says why); the
 * server's `can` flags say what this viewer may do. Plain text only: no ids.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Link } from "react-router";
import { HR_EXIT_FNF_STATUS_LABELS, HR_EXIT_REQUEST_REASON_MAX, hrExitReasonOnlySchema, permissions, type HrExitView } from "@timesheet/shared";
import {
  HR_EXITS_OFF_BANNER,
  HR_EXIT_CONFIDENTIAL_HEADING,
  HR_EXIT_NEEDS_APPROVAL,
  deactivationLine,
  exitDayText,
  exitLifecycle,
  exitNextStep,
  exitManagerLabel,
  exitStatusLabel,
  exitStatusTone,
  exitTypeLabel,
  offboardingServerMessage,
  pendingRequestText
} from "../../lib/hr-offboarding";
import { runInBackground } from "../../lib/run-in-background";
import { useHrmsStatus } from "../../lib/use-hrms";
import { HR_FNF_FILE_LABEL, fnfMonthOf, payrollServerMessage } from "../../lib/hr-payroll";
import { hrChecklistRunKey, hrChecklistsApi, hrExitsApi, hrPayrollApi } from "../../services/hr-api";
import { useAuthStore } from "../../store/auth";
import { PersonAvatar } from "../attendance/attendance-ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { HrChecklistRunView } from "./HrChecklistRunView";
import { HrChecklistStartDialog } from "./HrChecklistStartDialog";
import { HrExitAcceptDialog } from "./HrExitAcceptDialog";
import { HrExitConfirmDialog } from "./HrExitConfirmDialog";
import { HrExitInterviewAnswersView, HrExitInterviewDialog } from "./HrExitInterviewDialog";
import { HrExitLastDayDialog, type LastDayMode } from "./HrExitLastDayDialog";
import { EXIT_SHEET, FieldError } from "./hr-exit-form";
import { HrProgressBar } from "./HrProgressRing";
import { HrBorderBeam, HrStepper, revealProps } from "./ui";

type Dlg = "accept" | "withdraw" | "rescind" | "lastday" | "waiver" | "interview" | "handoff" | "signoff" | "checklist";
const NO_PERMISSIONS: string[] = [];

function noticeText(exit: Pick<HrExitView, "noticeDays" | "policyLastDay">): string {
  if (exit.noticeDays === null) return "No rule";
  const ends = exit.policyLastDay ? `, ends ${exitDayText(exit.policyLastDay)}` : "";
  return `${exit.noticeDays} days${ends}`;
}
function rehireText(v: boolean | null): string {
  if (v === null) return "Not decided";
  return v ? "Yes" : "No";
}

/** Notice to last working day, from dates already on the exit. Decorative: both dates are also written in the facts. */
function NoticeRunway({ from, to }: Readonly<{ from: string; to: string }>) {
  const start = Date.parse(from);
  const span = Date.parse(to) - start;
  if (!Number.isFinite(span) || span <= 0) return null;
  return (
    <div className="grid min-w-0 gap-2 rounded-xl border border-border bg-card p-4 shadow-xs" aria-hidden="true">
      <div className="flex min-w-0 flex-wrap justify-between gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span>
          <span className="font-semibold text-foreground">Handed in notice</span> {exitDayText(from)}
        </span>
        <span>
          <span className="font-semibold text-foreground">Last working day</span> {exitDayText(to)}
        </span>
      </div>
      <HrProgressBar fraction={(Date.now() - start) / span} className="h-2" />
    </div>
  );
}

function Fact({ label, children }: Readonly<{ label: string; children: React.ReactNode }>) {
  return (
    <div className="grid min-w-0 content-start gap-0.5 rounded-xl border border-border bg-muted/20 p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-sm">{children}</dd>
    </div>
  );
}

export function HrExitDetail({ exit }: Readonly<{ exit: HrExitView }>) {
  const qc = useQueryClient();
  const status = useHrmsStatus();
  const held = useAuthStore((s) => s.user?.permissions) ?? NO_PERMISSIONS;
  const on = status?.enabled.offboarding === true;
  const [dialog, setDialog] = useState<Dlg | null>(null);
  // Radix returns focus to the button that opened a dialog when it closes.
  const open = (d: Dlg) => setDialog(d);
  const close = () => setDialog(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["hr", "exits"] });
  const can = on ? exit.can : { accept: false, withdraw: false, rescind: false, interview: false, requestNoticeWaiver: false, requestLastDayChange: false, handOffFnf: false, requestFnfSignoff: false };
  const name = exit.subject.name;
  const manager = exitManagerLabel(exit);
  const blocked = deactivationLine(exit);
  const canStartChecklist = on && held.includes(permissions.HR_MANAGE) && exit.checklistRunId === null && (exit.status === "ACCEPTED" || exit.status === "COMPLETED");
  const lastDayMode: LastDayMode = dialog === "waiver" ? "waiver" : "change";
  const fnfMonth = fnfMonthOf(exit.lastWorkingDate);
  const downloadFnf = async () => {
    if (fnfMonth === null) return;
    try {
      await hrPayrollApi.downloadFnf(fnfMonth);
    } catch (e) {
      toast.error("Could not download the file", { description: payrollServerMessage(e) });
    }
  };
  const anyAction = Object.values(can).some(Boolean) || canStartChecklist;
  const lifecycle = exitLifecycle(exit);
  // The one thing for this viewer to do next. Buttons for it live in the card, not twice on the page.
  const next = exitNextStep(exit, can);

  const act = (fn: () => Promise<unknown>, success: string) => async (): Promise<string | null> => {
    try {
      await fn();
      toast.success(success);
      await refresh();
      return null;
    } catch (e) {
      runInBackground(refresh());
      return offboardingServerMessage(e);
    }
  };

  return (
    <div className="grid min-w-0 gap-4">
      {status && !on && <p className="rounded-lg border border-border p-3 text-sm text-muted-foreground">{HR_EXITS_OFF_BANNER}</p>}
      <Card className="rounded-xl shadow-xs">
        <CardHeader className="pb-3">
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            <PersonAvatar name={name} avatarUrl={exit.subject.avatarUrl} className="h-10 w-10" />
            <div className="min-w-0 flex-1">
              <CardTitle className="min-w-0 break-words text-base">{name}</CardTitle>
              <CardDescription>{exitTypeLabel(exit.type)}</CardDescription>
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <Badge variant={exitStatusTone(exit.status)}>{exitStatusLabel(exit.status)}</Badge>
              {exit.pendingRequestKind && <Badge variant="warning">{pendingRequestText(exit.pendingRequestKind)}</Badge>}
            </div>
          </div>
        </CardHeader>
        {(blocked || anyAction) && (
          <CardContent className="grid min-w-0 gap-4">
          {blocked && (
            <p role={exit.deactivationBlocked ? "alert" : undefined} className={exit.deactivationBlocked ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>
              {blocked}
            </p>
          )}
          {anyAction && (
            <div className="flex min-w-0 flex-wrap gap-2">
              {can.accept && next?.key !== "accept" && (
                <Button className="min-h-[44px]" onClick={() => open("accept")}>
                  Accept
                </Button>
              )}
              {can.requestNoticeWaiver && (
                <Button variant="outline" className="min-h-[44px]" onClick={() => open("waiver")}>
                  Ask for a notice waiver
                </Button>
              )}
              {can.requestLastDayChange && (
                <Button variant="outline" className="min-h-[44px]" onClick={() => open("lastday")}>
                  Change last day
                </Button>
              )}
              {can.handOffFnf && next?.key !== "handoff" && (
                <Button className="min-h-[44px]" onClick={() => open("handoff")}>
                  Mark inputs handed off
                </Button>
              )}
              {can.requestFnfSignoff && next?.key !== "signoff" && (
                <Button variant="outline" className="min-h-[44px]" onClick={() => open("signoff")}>
                  Ask for sign-off
                </Button>
              )}
              {canStartChecklist && (
                <Button variant="outline" className="min-h-[44px]" onClick={() => open("checklist")}>
                  Start a checklist
                </Button>
              )}
              {can.withdraw && (
                <Button variant="outline" className="min-h-[44px]" onClick={() => open("withdraw")}>
                  Withdraw
                </Button>
              )}
              {can.rescind && (
                <Button variant="outline" className="min-h-[44px] text-destructive" onClick={() => open("rescind")}>
                  Rescind
                </Button>
              )}
            </div>
          )}
          </CardContent>
        )}
      </Card>

      {lifecycle && (
        <Card className="rounded-xl shadow-xs">
          <CardContent className="p-4">
            <HrStepper label="Exit progress" steps={lifecycle.steps} current={lifecycle.current} />
          </CardContent>
        </Card>
      )}
      {next && (
        <section aria-label="Next step" className="relative grid min-w-0 gap-2 rounded-xl border border-border bg-card p-4 shadow-xs">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Next step for you</p>
          <h2 className="min-w-0 break-words text-base font-semibold">{next.title}</h2>
          <p className="min-w-0 break-words text-sm text-muted-foreground">{next.body}</p>
          {next.key === "accept" && (
            <div>
              <Button className="min-h-[44px]" onClick={() => open("accept")}>
                Accept
              </Button>
            </div>
          )}
          {next.key === "handoff" && (
            <div>
              <Button className="min-h-[44px]" onClick={() => open("handoff")}>
                Mark inputs handed off
              </Button>
            </div>
          )}
          {next.key === "signoff" && (
            <div>
              <Button className="min-h-[44px]" onClick={() => open("signoff")}>
                Ask for sign-off
              </Button>
            </div>
          )}
          {(next.key === "accept" || next.key === "handoff" || next.key === "signoff") && <HrBorderBeam />}
        </section>
      )}

      {exit.lastWorkingDate && exit.status === "ACCEPTED" && <NoticeRunway from={exit.submittedOn} to={exit.lastWorkingDate} />}

      <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[15rem_minmax(0,1fr)_17rem]">
      <div className="grid min-w-0 gap-4 xl:order-2">
      <Card className="rounded-xl shadow-xs">
        <CardContent className="min-w-0 p-4">
          <dl className="grid min-w-0 gap-3 sm:grid-cols-2">
            <Fact label="Handed in notice">{exitDayText(exit.submittedOn)}</Fact>
            <Fact label="Proposed last day">{exitDayText(exit.proposedLastDay)}</Fact>
            <Fact label="Last working day">{exit.lastWorkingDate ? exitDayText(exit.lastWorkingDate) : "Not set yet"}</Fact>
            <Fact label="Notice period">{noticeText(exit)}</Fact>
            <Fact label="Manager">{exit.manager ? exit.manager.name : "No manager"}{manager ? ` · ${manager}` : ""}</Fact>
            <Fact label="Final settlement (F&F)">
              <span className="block">{HR_EXIT_FNF_STATUS_LABELS[exit.fnfStatus]}</span>
              {fnfMonth !== null && held.includes(permissions.HR_PAYROLL) && (
                <Button type="button" variant="link" className="h-auto min-h-[44px] justify-start p-0" onClick={() => runInBackground(downloadFnf())}>
                  {HR_FNF_FILE_LABEL}
                </Button>
              )}
            </Fact>
            <Fact label="Can be hired again">{rehireText(exit.rehireEligible)}</Fact>
          </dl>
        </CardContent>
      </Card>

      <ExitChecklist runId={exit.checklistRunId} />
      </div>

      <Card className="min-w-0 rounded-xl shadow-xs xl:order-1">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Timeline</CardTitle>
        </CardHeader>
        <CardContent>
          {exit.timeline.length === 0 && <p className="text-sm text-muted-foreground">Nothing has happened yet.</p>}
          <ol className="grid min-w-0">
            {exit.timeline.map((t, i) => (
              <li key={`${t.at}-${i}`} {...revealProps(i, "relative grid min-w-0 gap-0.5 pb-4 pl-6 text-sm before:absolute before:left-0 before:top-1 before:h-3 before:w-3 before:rounded-full before:bg-primary before:ring-4 before:ring-primary/15 after:absolute after:bottom-0 after:left-[5px] after:top-5 after:w-0.5 after:bg-primary/15 last:pb-0 last:after:hidden")}>
                <span className="min-w-0 break-words">{t.label}</span>
                <span className="text-xs text-muted-foreground">{[exitDayText(t.at.slice(0, 10)), t.by?.name].filter(Boolean).join(" · ")}</span>
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>

      <Card aria-labelledby="exit-confidential" className="min-w-0 rounded-xl border-warning/30 bg-warning/5 shadow-xs xl:order-3">
        <CardHeader className="pb-3">
          <CardTitle id="exit-confidential" className="text-base">
            {HR_EXIT_CONFIDENTIAL_HEADING}
          </CardTitle>
          <CardDescription>Only HR sees this. Never share it with the person or their manager.</CardDescription>
        </CardHeader>
        <CardContent className="grid min-w-0 gap-4">
          <section aria-label="Reason" className="grid min-w-0 gap-1">
            <h3 className="text-sm font-medium">Reason</h3>
            <p className="min-w-0 whitespace-pre-wrap break-words text-sm text-muted-foreground">{exit.reason ?? "No reason given."}</p>
          </section>
          <section aria-label="Exit interview" className="grid min-w-0 gap-2">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-medium">Exit interview</h3>
              {can.interview && (
                <Button variant="outline" className="min-h-[44px]" onClick={() => open("interview")}>
                  {exit.interview ? "Edit" : "Record interview"}
                </Button>
              )}
            </div>
            {exit.interview ? <HrExitInterviewAnswersView answers={exit.interview} /> : <p className="text-sm text-muted-foreground">No interview recorded yet.</p>}
            {exit.interviewAt && <p className="text-xs text-muted-foreground">{`Recorded ${exitDayText(exit.interviewAt.slice(0, 10))}`}</p>}
          </section>
          <Link to={`/app/people/${encodeURIComponent(exit.subject.id)}`} className="focus-ring inline-flex min-h-[44px] w-fit items-center rounded text-sm font-medium text-primary hover:underline">
            {`Open ${name}'s HR record`}
          </Link>
        </CardContent>
      </Card>
      </div>

      <HrExitAcceptDialog open={dialog === "accept"} exit={exit} onClose={close} />
      <HrExitLastDayDialog open={dialog === "lastday" || dialog === "waiver"} mode={lastDayMode} exit={exit} onClose={close} />
      <HrExitInterviewDialog open={dialog === "interview"} exit={exit} onClose={close} />
      <HrExitConfirmDialog
        open={dialog === "withdraw"}
        title="Withdraw this exit?"
        description={`${name}'s resignation is closed and nothing changes for them. They can resign again later.`}
        confirmLabel="Withdraw"
        cancelLabel="Keep it"
        onConfirm={act(() => hrExitsApi.withdraw(exit.id), "Exit withdrawn.")}
        onClose={close}
      />
      <HrExitConfirmDialog
        open={dialog === "rescind"}
        title="Rescind this exit?"
        description={`${name} stays employed and the last working day is cleared. The exit checklist is cancelled.${exit.type === "RESIGNATION" ? "" : " Undoing an approved decision needs a second HR admin."}`}
        confirmLabel="Rescind"
        cancelLabel="Keep it"
        destructive
        onConfirm={act(() => hrExitsApi.rescind(exit.id), "Exit rescinded.")}
        onClose={close}
      />
      <HrExitConfirmDialog
        open={dialog === "handoff"}
        title="Mark the F&F inputs as handed off?"
        description="This tells payroll that the details for the final settlement are ready. You can then ask for sign-off."
        confirmLabel="Mark handed off"
        cancelLabel="Not yet"
        onConfirm={act(() => hrExitsApi.handOffFnf(exit.id), "Marked as handed off.")}
        onClose={close}
      />
      <SignoffDialog open={dialog === "signoff"} exitId={exit.id} onClose={close} />
      <HrChecklistStartDialog open={dialog === "checklist"} subject={{ kind: "user", userId: exit.subject.id }} name={name} kind="OFFBOARDING" onClose={close} />
    </div>
  );
}

function ExitChecklist({ runId }: Readonly<{ runId: string | null }>) {
  const q = useQuery({ queryKey: hrChecklistRunKey(runId ?? "none"), queryFn: () => hrChecklistsApi.run(runId ?? ""), enabled: runId !== null, retry: false });
  if (runId === null) return null;
  return (
    <section aria-label="Exit checklist" className="grid min-w-0 gap-2">
      {q.isLoading && <Skeleton className="h-24 w-full" aria-busy="true" aria-label="Loading the exit checklist" />}
      {q.isError && (
        <div role="alert" className="grid min-w-0 gap-2 rounded-lg border border-destructive/40 p-4">
          <p className="text-sm text-destructive">Could not load the exit checklist.</p>
          <div>
            <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(q.refetch())}>
              Try again
            </Button>
          </div>
        </div>
      )}
      {q.data && <HrChecklistRunView run={q.data} />}
    </section>
  );
}

/** "Ask for sign-off": a reason for the approver (3-500 characters), sent as a request. */
function SignoffDialog({ open, exitId, onClose }: Readonly<{ open: boolean; exitId: string; onClose: () => void }>) {
  const qc = useQueryClient();
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [serverProblem, setServerProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);
  const submit = async () => {
    if (inFlight.current) return;
    setServerProblem(null);
    const parsed = hrExitReasonOnlySchema.safeParse({ reason });
    if (!parsed.success) return setProblem(parsed.error.issues[0].message);
    setProblem(null);
    inFlight.current = true;
    setSending(true);
    try {
      await hrExitsApi.requestFnfSignoff(exitId, parsed.data.reason);
      toast.success(HR_EXIT_NEEDS_APPROVAL);
      await Promise.all([qc.invalidateQueries({ queryKey: ["hr", "exits"] }), qc.invalidateQueries({ queryKey: ["hr", "approvals"] })]);
      setReason("");
      onClose();
    } catch (e) {
      setServerProblem(offboardingServerMessage(e));
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !sending && onClose()}>
      <DialogContent className={EXIT_SHEET}>
        <DialogHeader className="border-b border-border pb-3">
          <DialogTitle>Ask for F&F sign-off</DialogTitle>
          <DialogDescription>An HR admin signs off the final settlement inputs in HR approvals.</DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            runInBackground(submit());
          }}
        >
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="exit-signoff-reason">Note for the approver *</Label>
            <Textarea id="exit-signoff-reason" rows={3} maxLength={HR_EXIT_REQUEST_REASON_MAX} aria-invalid={Boolean(problem)} aria-describedby={problem ? "exit-signoff-err" : undefined} value={reason} onChange={(e) => setReason(e.target.value)} />
            <FieldError id="exit-signoff-err" message={problem} />
          </div>
          {serverProblem && (
            <p role="alert" className="text-sm text-destructive">
              {serverProblem}
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending} onClick={onClose}>
              Not yet
            </Button>
            <Button type="submit" className="min-h-[44px]" disabled={sending}>
              {sending ? "Sending..." : "Send for approval"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
