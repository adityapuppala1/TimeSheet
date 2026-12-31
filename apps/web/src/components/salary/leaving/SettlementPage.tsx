/**
 * /app/people/salary/settlements/:id: one person's final settlement. The two amounts with their last days come first. What may be done
 * comes from the server (`can`, `blockers`); nothing is decided or worked out here. Each opening is recorded.
 */
import { ActsBar } from "../../phone/money/parts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LogOut } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { HR_SALARY_FLAG_LABELS, HR_SALARY_SETTLEMENT_PART_LABELS, type HrSalaryFlag, type HrSalaryMyAccess, type HrSalarySettlementPart, type HrSalarySettlementView } from "@timesheet/shared";
import { approveHint, dayName, hasAmount, monthName, needsNote, pollMs, progressText, reasonText, RUN_STEPS, runStep, sortUnusual } from "../../../lib/hr-salary";
import { HR_SALARY_KEY, SALARY_QUERY, hrSalaryApi } from "../../../services/hr-salary-api";
import { hrSalaryLeavingApi, SETTLEMENT_KEY } from "../../../services/hr-salary-leaving-api";
import { NoteBox, StepRail, Tag, WorkCard } from "../../exit-work/exit-ui";
import { useHrWrite } from "../../joining/use-hr-write";
import { PayNotFound, Restricted } from "../../pay/pay-ui";
import { HrConfirmDialog, HrLoadError } from "../../people/hr-org-ui";
import { HrPageHeader } from "../../people/ui";
import { Button } from "../../ui/button";
import { Skeleton } from "../../ui/skeleton";
import { SetUpLink } from "../RunActions";
import { ApprovalEnded, AttendanceGap, Facts, ReasonSheet, RunStateTag, TrialNote } from "../salary-ui";
import { DecisionsSheet } from "./SettlementDecisions";
import { paymentRows, SettlementApproveSheet, SettlementPaidSheet } from "./SettlementSheets";
import { BackLink, Decided, isHidden, Refusal, SalaryReader, useFocusTarget } from "./shared";
import { decisionRows, earlierLeave, paidLeaveBefore, paymentStatus, settlementPath } from "./words";

export const PeopleSalarySettlementPage = () => <SalaryReader>{(access) => <Load access={access} />}</SalaryReader>;

function Load({ access }: Readonly<{ access: HrSalaryMyAccess }>) {
  const { id = "" } = useParams();
  const q = useQuery({ queryKey: [...SETTLEMENT_KEY, id], queryFn: () => hrSalaryLeavingApi.settlement(id), refetchInterval: (query) => pollMs(query.state.data?.run), ...SALARY_QUERY });
  if (isHidden(q.error)) return <PayNotFound />;
  if (q.data) return <Settlement view={q.data} access={access} reload={() => q.refetch()} />;
  if (q.isError) return <HrLoadError error={q.error} fallback="The settlement could not be loaded." onRetry={() => q.refetch()} />;
  return <Skeleton className="h-64 w-full" aria-busy="true" aria-label="Loading the settlement" />;
}

type Asking = null | { kind: "decide" | "send" | "approve" | "back" | "discard" } | { kind: "paid"; part: HrSalarySettlementPart } | { kind: "note"; userId: string; flag: HrSalaryFlag; detail?: string; text: string };

function Settlement({ view, access, reload }: Readonly<{ view: HrSalarySettlementView; access: HrSalaryMyAccess; reload: () => Promise<unknown> }>) {
  const qc = useQueryClient();
  const { run, payments, decisions } = view;
  const name = view.person?.name ?? "Former user";
  const [asking, setAsking] = useState<Asking>(null);
  const next = useFocusTarget();
  const write = useHrWrite<unknown>("That did not go through. Try again.");
  const close = () => {
    write.clear();
    setAsking(null);
  };
  const open = (what: Asking) => {
    write.clear();
    setAsking(what);
  };
  // A run route answers with the run only, so the settlement is read again after it. After a refusal too: the screen may be out of date.
  const act = (work: () => Promise<unknown>) =>
    write.run(
      async () => {
        try {
          await work();
        } finally {
          await reload();
        }
      },
      () => {
        qc.removeQueries({ queryKey: [...HR_SALARY_KEY, "run", run.id] });
        setAsking(null);
        next.focus();
      }
    );
  const mayNote = access.prepare && run.state === "READY";
  const hint = approveHint(run, access);
  const workedOut = run.totals !== null;
  const finished = run.state === "APPROVED" || run.state === "PAID";
  const userId = view.person?.id;
  return (
    <div className="grid min-w-0 gap-4">
      <BackLink to="/app/people/salary?tab=settlements" label="All final settlements" />
      <HrPageHeader title={`Final settlement: ${name}`} icon={LogOut} description={`Last working day ${dayName(view.lastDay)}. Opening it is recorded.`} actions={<><RunStateTag state={run.state} />{run.trial && <Tag tone="warning">Trial</Tag>}<Restricted /></>} />
      <TrialNote text={run.notChecked} />
      <ApprovalEnded text={run.approvalEnded} />

      <WorkCard title="Two payments, two last days">
        <ul aria-label="The two payments" className="grid min-w-0 gap-3 sm:grid-cols-2">
          {payments.map((p) => {
            const row = paymentRows([p])[0];
            return (
              <li key={p.part} className="grid min-w-0 content-start gap-1 rounded-lg border border-border p-3">
                <h3 className="text-sm font-semibold">{row.name}</h3>
                <p className="break-words text-2xl font-bold tabular-nums">{row.value}</p>
                <p className="text-sm">{row.note}</p>
                <p className="break-words text-sm text-muted-foreground">{paymentStatus(p)}</p>
                {view.can.pay && !p.paidOn && p.amount !== null && hasAmount(p.amount) && (
                  <Button className="min-h-[44px] justify-self-start" aria-label={`Record payment: ${HR_SALARY_SETTLEMENT_PART_LABELS[p.part]}`} onClick={() => open({ kind: "paid", part: p.part })}>Record payment</Button>
                )}
              </li>
            );
          })}
        </ul>
        {!finished && run.state !== "DISCARDED" && <NoteBox>{`While this settlement is neither approved nor thrown away, the salary run of ${monthName(run.month)} can't be sent.`}</NoteBox>}
        {run.state === "APPROVED" && <NoteBox>Pay outside TimeSphere, then record each payment here. TimeSphere pays nobody.</NoteBox>}
      </WorkCard>
      <NoteBox>The program doesn't check for breaks in service. A person has to, and says so in the decisions.</NoteBox>
      {view.attendance && <AttendanceGap gap={view.attendance} of={name} />}
      {(view.earlier?.length ?? 0) > 0 && (
        <WorkCard title="Earlier settlements">
          <ul aria-label="Earlier settlements" className="grid min-w-0 divide-y divide-border">
            {view.earlier!.map((e) => (
              <li key={e.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0 text-sm">
                  <p className="break-words font-medium">{`Last working day ${dayName(e.lastDay)}`}</p>
                  <p className="break-words text-muted-foreground">{earlierLeave(e.leaveDays)}</p>
                </div>
                <Button asChild variant="outline" className="min-h-[44px]">
                  <Link to={settlementPath(e.id)} aria-label={`Open the settlement up to ${dayName(e.lastDay)}`}>Open</Link>
                </Button>
              </li>
            ))}
          </ul>
          {view.can.decide && paidLeaveBefore(view) && <NoteBox tone="warn">No days of unused leave are suggested: an earlier settlement has paid leave. A person has to work out the days and enter them.</NoteBox>}
        </WorkCard>
      )}

      {run.state !== "DISCARDED" && <StepRail label="Steps of this settlement" steps={RUN_STEPS} current={runStep(run.state)} />}
      <section ref={next.ref} tabIndex={-1} aria-label="What happens next" className="focus-ring min-w-0 rounded-xl">
        <WorkCard title="What happens next">
          <Facts
            label="Who did what"
            rows={[
              { name: "Started by", value: run.startedBy?.name ?? "-" },
              { name: "Decisions by", value: view.decidedBy?.name ?? "Not entered" },
              { name: "Sent for approval by", value: run.sentBy?.name ?? "Not sent" },
              { name: "Approved by", value: run.approvedBy ? [run.approvedBy.name, run.approvedAt && dayName(run.approvedAt)].filter(Boolean).join(", ") : "Not approved" }
            ]}
          />
          {run.state === "CALCULATING" && <NoteBox role="status"><span className="font-semibold">Being worked out.</span> {progressText(run)}</NoteBox>}
          {run.legal && <NoteBox tone="warn" role="alert">{run.legal}</NoteBox>}
          {run.stopped && run.stopped !== run.legal && <NoteBox tone="warn">{`The last calculation stopped: ${run.stopped}`}</NoteBox>}
          {run.outOfDate && <NoteBox tone="warn">Something has changed since this was worked out. Work it out again.</NoteBox>}
          {run.refused.map((r) => <NoteBox key={r.userId} tone="warn"><span className="font-semibold">Could not be worked out.</span> {r.reason}{access.setup && <SetUpLink code={r.code} name={name} />}</NoteBox>)}
          {run.sentBackReason && run.state === "READY" && <NoteBox tone="warn"><span className="font-semibold">Sent back:</span> {run.sentBackReason}</NoteBox>}
          {hint && <NoteBox>{hint}</NoteBox>}
          {run.blockers.length > 0 && (run.state === "READY" || run.state === "SENT") && (
            <div className="grid gap-1">
              <p className="text-sm font-semibold">In the way</p>
              <ul aria-label="What is in the way" className="list-disc pl-5 text-sm">{run.blockers.map((b) => <li key={b} className="break-words">{b}</li>)}</ul>
            </div>
          )}
          {run.state === "DISCARDED" && <p className="text-sm">This settlement was thrown away. It can be started again from the exit.</p>}
          <Refusal text={asking ? null : write.problem} />
          <ActsBar className="flex flex-wrap gap-2">
            {view.can.decide && <Button className="min-h-[44px]" variant={decisions ? "outline" : "default"} onClick={() => open({ kind: "decide" })}>{decisions ? "Change decisions" : "Enter decisions"}</Button>}
            {run.can.calculate && decisions && <Button className="min-h-[44px]" variant={workedOut ? "outline" : "default"} aria-disabled={write.pending || undefined} onClick={() => act(() => hrSalaryApi.calculate(run.id, run.seen))}>{workedOut ? "Work out again" : "Work out"}</Button>}
            {run.can.send && <Button className="min-h-[44px]" onClick={() => open({ kind: "send" })}>Send for approval</Button>}
            {run.can.approve && <Button className="min-h-[44px]" onClick={() => open({ kind: "approve" })}>Approve…</Button>}
            {run.can.sendBack && <Button variant="outline" className="min-h-[44px]" onClick={() => open({ kind: "back" })}>Send back</Button>}
            {run.can.discard && <Button variant="ghost" className="min-h-[44px]" onClick={() => open({ kind: "discard" })}>Throw away</Button>}
          </ActsBar>
        </WorkCard>
      </section>

      {run.unusual.length > 0 && (
        <WorkCard title="Worth a look">
          <ul aria-label="Worth a look" className="grid min-w-0 divide-y divide-border">
            {sortUnusual(run.unusual).map((u) => (
              <li key={u.flag} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0">
                  <p className="break-words text-sm font-medium">{HR_SALARY_FLAG_LABELS[u.flag]}</p>
                  {u.detail && <p className="break-words text-sm">{u.detail}</p>}
                  {reasonText(u) && <p className="break-words text-sm text-muted-foreground">{reasonText(u)}</p>}
                  {u.note && <p className="break-words text-sm">{`Note: ${u.note}`}</p>}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {needsNote(u) && <Tag tone="warning">Needs a note</Tag>}
                  {mayNote && <Button variant="outline" className="min-h-[44px]" aria-label={`${u.note ? "Change note" : "Write a note"}: ${HR_SALARY_FLAG_LABELS[u.flag]}`} onClick={() => open({ kind: "note", userId: u.userId, flag: u.flag, detail: u.detail, text: u.note ?? "" })}>{u.note ? "Change note" : "Write a note"}</Button>}
                </div>
              </li>
            ))}
          </ul>
        </WorkCard>
      )}

      <WorkCard title="What people decided">
        {decisions ? <Decided label="Decisions" rows={decisionRows(decisions)} /> : <p className="text-sm text-muted-foreground">Nothing is entered yet. The settlement can't be worked out before it is.</p>}
      </WorkCard>

      {userId && access.view && workedOut && (
        <WorkCard title="Every line, and the payslip">
          <p className="text-sm">{finished ? "The result page has every line and the payslip download. Somebody who has left can't sign in, so give them the payslip." : "The result shows how each amount was worked out. The payslip is there once the settlement is approved."}</p>
          <Button asChild variant="outline" className="min-h-[44px] justify-self-start">
            <Link to={`/app/people/salary/runs/${encodeURIComponent(run.id)}/people/${encodeURIComponent(userId)}`}>{finished ? "Open result and payslip" : "Open the result"}</Link>
          </Button>
        </WorkCard>
      )}

      {asking?.kind === "decide" && <DecisionsSheet view={view} saving={write.pending} problem={write.problem} onClose={close} onSave={(seen, d) => act(() => hrSalaryLeavingApi.decideSettlement(run.id, seen, d))} />}
      {asking?.kind === "approve" && <SettlementApproveSheet view={view} saving={write.pending} problem={write.problem} onClose={close} onApprove={(seen, fingerprint) => act(() => hrSalaryApi.approve(run.id, seen, fingerprint))} />}
      <HrConfirmDialog open={asking?.kind === "send"} title="Send for approval?" body="Somebody who had no hand in this settlement approves it or sends it back. While it waits, nothing in it can be changed." action="Send" onClose={() => setAsking(null)} onConfirm={() => act(() => hrSalaryApi.send(run.id, run.seen, run.fingerprint ?? ""))} />
      <HrConfirmDialog open={asking?.kind === "discard"} title="Throw this settlement away?" body="Its decisions, figures and notes are deleted. It can be started again." action="Throw away" onClose={() => setAsking(null)} onConfirm={() => act(() => hrSalaryApi.discard(run.id, run.seen))} />
      {asking?.kind === "back" && <ReasonSheet guarded title="Send back" description="The preparer reads this." label="What has to change" action="Send back" saving={write.pending} problem={write.problem} onClose={close} onSubmit={(reason) => act(() => hrSalaryApi.sendBack(run.id, run.seen, reason))} />}
      {asking?.kind === "note" && <ReasonSheet guarded title={HR_SALARY_FLAG_LABELS[asking.flag]} description="The approver sees this note. Don't write amounts in it." about={asking.detail} label="Why this is right" action="Save" optional initial={asking.text} saving={write.pending} problem={write.problem} onClose={close} onSubmit={(note) => act(() => hrSalaryApi.note(run.id, asking.userId, { seen: run.seen, code: asking.flag, note }))} />}
      {asking?.kind === "paid" && (
        <SettlementPaidSheet part={asking.part} lastDay={view.lastDay} name={name} saving={write.pending} problem={write.problem} dayRefused={write.code === "HR_SALARY_STATE" || write.code === "HR_SALARY_INVALID"} onDay={write.clear} onClose={close} onSubmit={(paidOn, reference) => act(() => hrSalaryLeavingApi.settlementPaid(run.id, { seen: run.seen, part: asking.part, paidOn, reference }))} />
      )}
    </div>
  );
}
