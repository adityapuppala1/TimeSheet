/**
 * 7.x late marks: N late punch-ins in a month PROPOSE a leave deduction; a super admin decides.
 *
 * - MyLateMarksCard (My attendance rail): "Late this month: 2 of 3", the dates, and the person's own
 *   proposals with their status. Only ever the caller's own (GET /attendance/late-marks/me).
 * - LateMarksInbox (Team rail / Approvals tab): proposals in the caller's Team scope. Managers and
 *   admins read; only a super admin (`canDecide`, decided by the server) confirms, waives, reverses or
 *   recalculates. A waive and a reverse need a reason, because the person is told. A confirmed
 *   deduction flagged for review can also be kept as is (reason recorded and audited, no balance change).
 * Both render nothing while the rule is off and nothing is waiting. Wording: lib/late-marks.ts.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Inbox, RefreshCw } from "lucide-react";
import { useState } from "react";
import {
  canKeepAsIs,
  lateDatesText,
  lateMarkOutcomeText,
  lateMarkReasonLabel,
  lateMarkReasonProblem,
  type LateMarkReasonAction,
  lateMarkStatusText,
  lateMarkTone,
  lateProgressText,
  monthLabel,
  oneLateAway
} from "../../lib/late-marks";
import { runInBackground } from "../../lib/run-in-background";
import { lateMarksApi, type LateMarkRow } from "../../services/attendance-api";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { EmptyState } from "../ui/empty-state";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { CardError, SectionCard } from "./attendance-ui";
import { useModuleAllowed } from "../../lib/module-access";

const serverMessage = (err: unknown, fallback: string) => (err as { response?: { data?: { message?: string } } })?.response?.data?.message ?? fallback;
export const LATE_MARKS_KEY = ["attendance", "late-marks"] as const;
const MINE_KEY = [...LATE_MARKS_KEY, "me"] as const;

function useMyLateMarks() {
  const allowed = useModuleAllowed("attendance.late_marks");
  return useQuery({ queryKey: MINE_KEY, queryFn: lateMarksApi.mine, enabled: allowed, staleTime: 60_000, retry: false });
}

/** Is the late-mark rule on, as the signed-in person sees it? */
export function useLateMarksOn(): boolean {
  return useMyLateMarks().data?.enabled === true;
}

function StatusBadge({ m }: Readonly<{ m: LateMarkRow }>) {
  return <Badge variant={lateMarkTone(m)}>{lateMarkStatusText(m)}</Badge>;
}

export function MyLateMarksCard() {
  const mine = useMyLateMarks();
  if (!mine.data?.enabled && !mine.isError) return null;
  if (mine.isError) return <CardError message="Your late punch-ins could not be loaded." onRetry={() => runInBackground(mine.refetch())} />;
  const d = mine.data;
  if (!d?.enabled) return null;
  const near = oneLateAway(d.lateCount, d.threshold, d.repeat);
  return (
    <SectionCard
      title="Late punch-ins"
      description={`${d.threshold} late punch-ins in a month propose a deduction of ${d.deductionDays === 1 ? "1 day" : "half a day"} for an administrator to review. Nothing is deducted automatically.`}
      headingId="att-late-marks"
    >
      <div className="grid gap-2 text-sm">
        <p className={near ? "font-medium text-warning-ink" : undefined}>
          {lateProgressText(d.lateCount, d.threshold, d.repeat)}
          <span className="text-muted-foreground"> · {monthLabel(d.month)}</span>
        </p>
        {d.lateDates.length > 0 && <p className="break-words text-xs text-muted-foreground">Late on {lateDatesText(d.lateDates)}</p>}
        {near && <p className="text-xs text-muted-foreground">One more late punch-in this month proposes a deduction. If a day is wrong, ask for a correction.</p>}
        {d.proposals.length > 0 && (
          <ul className="grid gap-2" aria-label="Your late-mark proposals">
            {d.proposals.map((m) => (
              <li key={m.id} className="grid min-w-0 gap-1 rounded-lg border border-border p-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="font-medium">{monthLabel(m.month)}</span>
                  <StatusBadge m={m} />
                </div>
                <p className="break-words text-xs text-muted-foreground">{lateMarkOutcomeText(m)}</p>
                <p className="break-words text-xs text-muted-foreground">Late on {lateDatesText(m.lateDates)}</p>
                {m.decisionNote && m.status !== "CONFIRMED" && <p className="break-words text-xs text-muted-foreground">Reason: {m.decisionNote}</p>}
                {m.reverseReason && <p className="break-words text-xs text-muted-foreground">Reversed: {m.reverseReason}</p>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </SectionCard>
  );
}

type Pending = { id: string; action: LateMarkReasonAction } | null;

/** The submit button of the reason form, per action. */
const SUBMIT_LABEL: Record<LateMarkReasonAction, string> = { waive: "Waive", keep: "Keep as is", reverse: "Reverse" };

export function LateMarksInbox() {
  const qc = useQueryClient();
  const on = useLateMarksOn();
  const [view, setView] = useState<"open" | "all">("open");
  const [pending, setPending] = useState<Pending>(null);
  const [reason, setReason] = useState("");
  const list = useQuery({ queryKey: [...LATE_MARKS_KEY, "list", view], queryFn: () => lateMarksApi.list(view), retry: false });
  const invalidate = () => runInBackground(qc.invalidateQueries({ queryKey: LATE_MARKS_KEY }));
  const close = () => {
    setPending(null);
    setReason("");
  };

  const decide = useMutation({
    mutationFn: ({ id, action, text }: { id: string; action: "confirm" | LateMarkReasonAction; text?: string }) => {
      if (action === "confirm") return lateMarksApi.confirm(id);
      if (action === "keep") return lateMarksApi.keep(id, text ?? "");
      return action === "waive" ? lateMarksApi.waive(id, text ?? "") : lateMarksApi.reverse(id, text ?? "");
    },
    onSuccess: (row, v) => {
      if (v.action === "confirm") toast.success("Deduction confirmed", { description: lateMarkOutcomeText(row) });
      else if (v.action === "keep") toast.success("Kept as is", { description: "The deduction stands and is no longer flagged. Nothing changed on the balance." });
      else toast.success(v.action === "waive" ? "Proposal waived" : "Deduction reversed", { description: "The person has been told." });
      close();
      invalidate();
    },
    onError: (err) => {
      toast.error("Could not record that decision", { description: serverMessage(err, "Try again.") });
      invalidate();
    }
  });

  const recalc = useMutation({
    mutationFn: () => lateMarksApi.recalculate(),
    onSuccess: (r) => {
      toast.success("Late marks recalculated", { description: `${r.created + r.revived} new, ${r.voided} no longer apply, ${r.flagged} confirmed ones need another look.` });
      invalidate();
    },
    onError: (err) => toast.error("Could not recalculate", { description: serverMessage(err, "Try again.") })
  });

  const items = list.data?.items ?? [];
  // Rows already written stay reviewable after the rule is switched off.
  if (!on && items.length === 0) return null;
  const canDecide = Boolean(list.data?.canDecide);
  const problem = pending ? lateMarkReasonProblem(reason, pending.action) : null;

  return (
    <SectionCard
      title="Late marks"
      description={canDecide ? "Repeated late punch-ins. Nothing is deducted until you confirm; a waive or a reversal needs a reason." : "Repeated late punch-ins in your team. A super admin decides each one."}
      headingId="att-late-marks-inbox"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Button variant={view === "open" ? "secondary" : "ghost"} size="sm" className="min-h-[44px] sm:min-h-8" aria-pressed={view === "open"} onClick={() => setView("open")}>
          Open
        </Button>
        <Button variant={view === "all" ? "secondary" : "ghost"} size="sm" className="min-h-[44px] sm:min-h-8" aria-pressed={view === "all"} onClick={() => setView("all")}>
          All
        </Button>
        {canDecide && on && (
          <Button variant="ghost" size="sm" className="ml-auto min-h-[44px] gap-1 sm:min-h-8" disabled={recalc.isPending} onClick={() => recalc.mutate()}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            {recalc.isPending ? "Recalculating…" : "Recalculate"}
          </Button>
        )}
      </div>
      {list.isLoading && <Skeleton className="h-16 w-full" />}
      {list.isError && <CardError message="Late marks could not be loaded." onRetry={() => runInBackground(list.refetch())} />}
      {list.data && items.length === 0 && <EmptyState compact icon={Inbox} title="Nothing waiting" description="Proposals from repeated late punch-ins show up here." />}
      {items.length > 0 && (
        <ul className="grid gap-2" aria-label="Late-mark proposals">
          {items.map((m) => (
            <li key={m.id} className="grid min-w-0 gap-2 rounded-lg border border-border p-3 text-sm">
              <div className="min-w-0">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <p className="min-w-0 truncate font-medium">{m.user?.name ?? "Someone"}</p>
                  <StatusBadge m={m} />
                </div>
                <p className="text-xs text-muted-foreground">
                  {monthLabel(m.month)} · {m.lateDates.length} late: {lateDatesText(m.lateDates)}
                </p>
                <p className="break-words text-xs text-muted-foreground">{lateMarkOutcomeText(m)}</p>
                {m.needsReview && <p className="text-xs text-warning-ink">The late days behind this changed after it was confirmed. Reverse it if it no longer applies, or keep it as is.</p>}
                {m.reviewKeptReason && <p className="break-words text-xs text-muted-foreground">Kept as is: {m.reviewKeptReason}</p>}
              </div>
              {canDecide && pending?.id === m.id ? (
                <div className="grid gap-2">
                  <Label htmlFor={`late-mark-reason-${m.id}`} className="text-xs">
                    {lateMarkReasonLabel(pending.action)}
                  </Label>
                  <Textarea id={`late-mark-reason-${m.id}`} rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus aria-invalid={Boolean(reason) && Boolean(problem)} />
                  {reason && problem && <p className="text-xs text-destructive-ink">{problem}</p>}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant={pending.action === "reverse" ? "destructive" : "default"}
                      className="min-h-[44px]"
                      disabled={Boolean(problem) || decide.isPending}
                      onClick={() => decide.mutate({ id: m.id, action: pending.action, text: reason.trim() })}
                    >
                      {SUBMIT_LABEL[pending.action]}
                    </Button>
                    <Button variant="ghost" className="min-h-[44px]" onClick={close}>
                      Back
                    </Button>
                  </div>
                </div>
              ) : (
                canDecide && (
                  <div className="flex flex-wrap gap-2">
                    {m.status === "PROPOSED" && (
                      <>
                        <Button size="sm" className="min-h-[44px] sm:min-h-8" disabled={decide.isPending} onClick={() => decide.mutate({ id: m.id, action: "confirm" })}>
                          Confirm
                        </Button>
                        <Button variant="outline" size="sm" className="min-h-[44px] sm:min-h-8" onClick={() => { setPending({ id: m.id, action: "waive" }); setReason(""); }}>
                          Waive…
                        </Button>
                      </>
                    )}
                    {canKeepAsIs(m) && (
                      <Button variant="outline" size="sm" className="min-h-[44px] sm:min-h-8" onClick={() => { setPending({ id: m.id, action: "keep" }); setReason(""); }}>
                        Keep as is…
                      </Button>
                    )}
                    {m.status === "CONFIRMED" && (
                      <Button variant="outline" size="sm" className="min-h-[44px] sm:min-h-8" onClick={() => { setPending({ id: m.id, action: "reverse" }); setReason(""); }}>
                        Reverse…
                      </Button>
                    )}
                  </div>
                )
              )}
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}
