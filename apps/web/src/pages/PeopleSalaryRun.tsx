/** /app/people/salary/runs/:id: one month's run. What may be done comes from the server (`can`, `blockers`); nothing is decided here. */
import { ActsBar } from "../components/phone/money/parts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Calculator } from "lucide-react";
import { useRef, useState } from "react";
import { Link, Navigate, useParams } from "react-router";
import { HR_SALARY_FLAG_LABELS, HR_SALARY_LEAVE_OUT_AT_ONCE, type HrSalaryFlag, type HrSalaryMyAccess, type HrSalaryRunView } from "@timesheet/shared";
import { NoteBox, StepRail, Tag, WorkCard } from "../components/exit-work/exit-ui";
import { errorStatus, useHrWrite } from "../components/joining/use-hr-write";
import { PayNotFound, Restricted } from "../components/pay/pay-ui";
import { HrConfirmDialog, HrField, HrLoadError, HrSheetForm } from "../components/people/hr-org-ui";
import { HrPageHeader } from "../components/people/ui";
import { RunOutputs } from "../components/salary/files/RunOutputs";
import { settlementPath } from "../components/salary/leaving/words";
import { BeginSettlement, ExitLink, SetUpLink } from "../components/salary/RunActions";
import { SalaryGate } from "../components/salary/SalaryGate";
import { ApproveSheet, ClosedList, EarlierRuns, totalsRows, UndecidedList } from "../components/salary/RunConfirm";
import { RunCompare } from "../components/salary/RunCompare";
import { RunPeople } from "../components/salary/RunPeople";
import { ApprovalEnded, AttendanceGap, Check, Facts, FoldList, Problem, ReasonSheet, RunStateTag, TrialNote } from "../components/salary/salary-ui";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Skeleton } from "../components/ui/skeleton";
import { approveHint, dayName, inr, monthName, needsNote, openNotes, people, pollMs, progressText, readsRuns, reasonText, RUN_STEPS, runStep, sortUnusual, stateName, today } from "../lib/hr-salary";
import { useSalaryAccess } from "../lib/use-hr-salary";
import { usePhoneFrame } from "../lib/phone-look";
import { useCloseGuard } from "../components/salary/use-close-guard";
import { useAuthStore } from "../store/auth";
import { HR_SALARY_KEY, SALARY_QUERY, hrSalaryApi } from "../services/hr-salary-api";

const approvedText = (run: { approvedBy: { name: string } | null; approvedAt: string | null }): string => {
  if (!run.approvedBy) return "Not approved";
  return run.approvedAt ? [run.approvedBy.name, dayName(run.approvedAt)].join(", ") : run.approvedBy.name;
};

export const PeopleSalaryRunPage = () => <SalaryGate><PeopleSalaryRunContent /></SalaryGate>;
function PeopleSalaryRunContent() {
  const { id = "" } = useParams();
  const access = useSalaryAccess();
  const reads = readsRuns(access.data);
  const q = useQuery({ queryKey: [...HR_SALARY_KEY, "run", id], queryFn: () => hrSalaryApi.run(id), enabled: reads, refetchInterval: (query) => pollMs(query.state.data), ...SALARY_QUERY });
  if ((access.data && !reads) || errorStatus(q.error) === 404 || errorStatus(q.error) === 403) return <PayNotFound />;
  if (access.isError) return <HrLoadError error={access.error} fallback="The page could not be loaded." onRetry={() => access.refetch()} />;
  // A settlement is a run about one person; it has its own page, and notices may link here.
  if (q.data?.kind === "SETTLEMENT") return <Navigate to={settlementPath(q.data.id)} replace />;
  if (access.data && q.data) return <Run run={q.data} access={access.data} reload={() => q.refetch()} />;
  if (q.isError) return <HrLoadError error={q.error} fallback="The salary run could not be loaded." onRetry={() => q.refetch()} />;
  return <Skeleton className="h-64 w-full" aria-busy="true" aria-label="Loading the salary run" />;
}

const WAITS = { OUT: "Left out, work out again to apply", BACK: "Put back, work out again to apply" } as const;
const nameList = (names: string[]) => (names.length > 8 ? `${names.slice(0, 8).join(", ")} and ${names.length - 8} more` : names.join(", "));
const LEAVE_EFFECT = "This run will not include them. Work the run out again afterwards.";
const leaveText = (chosen: ReadonlyArray<{ name: string }>) => (chosen.length > 1 ? `${nameList(chosen.map((p) => p.name))}. ${LEAVE_EFFECT}` : LEAVE_EFFECT);
type Asking = null | { kind: "send" | "approve" | "back" | "paid" | "discard" } | { kind: "leave"; people: Array<{ userId: string; name: string }> } | { kind: "note"; userId: string; name: string; flag: HrSalaryFlag; detail?: string; text: string };

function LeftOutCard({ run, mayNote, self, busy, onPutBack }: Readonly<{ run: HrSalaryRunView; mayNote: boolean; self: string | undefined; busy: boolean; onPutBack: (userId: string) => void }>) {
  if (run.leftOut.length === 0) return null;
  return (
    <WorkCard title={`Left out: ${people(run.counts.LEFT_OUT)}`}>
      <FoldList
        label="Left out"
        className="divide-y divide-border"
        rows={run.leftOut.map((r) => (
          <li key={r.userId} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-2">
            <div className="min-w-0">
              <p className="break-words text-sm font-medium">{r.name}</p>
              {r.waits !== "BACK" && <p className="break-words text-sm text-muted-foreground">{r.reason}</p>}
              {r.waits && <Tag tone="warning">{WAITS[r.waits]}</Tag>}
            </div>
            {mayNote && r.waits !== "BACK" && r.userId !== self && <Button variant="outline" className="min-h-[44px]" aria-label={`Put back ${r.name}`} disabled={busy} onClick={() => onPutBack(r.userId)}>Put back</Button>}
          </li>
        ))}
      />
    </WorkCard>
  );
}

function chooseLabel(picked: number, atOnce: number, all: number): string {
  if (picked >= atOnce) return "Choose none";
  return atOnce < all ? `Choose the first ${atOnce}` : "Choose all";
}

function Run({ run, access, reload }: Readonly<{ run: HrSalaryRunView; access: HrSalaryMyAccess; reload: () => Promise<unknown> }>) {
  const qc = useQueryClient();
  const self = useAuthStore((s) => s.user?.id);
  const [asking, setAsking] = useState<Asking>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const next = useRef<HTMLElement>(null);
  // The button that was pressed is gone afterwards, so the focus goes to what comes next. After the dialog has given it back.
  const toNext = () => window.setTimeout(() => next.current?.focus(), 50);
  const write = useHrWrite<HrSalaryRunView>("That did not go through. Try again.");
  const show = (next: HrSalaryRunView) => qc.setQueryData([...HR_SALARY_KEY, "run", run.id], next);
  const close = () => {
    write.clear();
    setAsking(null);
  };
  const act = (work: () => Promise<HrSalaryRunView>, after?: () => void) =>
    write.run(
      () =>
        work().catch(async (error: unknown) => {
          // What the screen shows may no longer be true.
          await reload();
          throw error;
        }),
      (answer) => {
        show(answer);
        setAsking(null);
        setChosen([]);
        after?.();
      }
    );
  const open = (what: Asking) => {
    write.clear();
    setAsking(what);
  };
  const mayNote = access.prepare && run.state === "READY";
  const hint = approveHint(run, access);
  const workedOut = run.totals !== null;
  const leavable = mayNote ? run.refused.filter((r) => r.code !== "OWN") : [];
  // More than the server takes in one step are left out in several.
  const atOnce = leavable.slice(0, HR_SALARY_LEAVE_OUT_AT_ONCE);
  const picked = leavable.filter((r) => chosen.includes(r.userId));
  return (
    <div className="grid min-w-0 gap-4">
      <Button asChild variant="ghost" className="min-h-[44px] justify-self-start px-2">
        <Link to="/app/people/salary"><ArrowLeft className="h-4 w-4" aria-hidden="true" />All salary runs</Link>
      </Button>
      <HrPageHeader title={`Salary run, ${monthName(run.month)}`} icon={Calculator} description="One person prepares, another approves." actions={<><RunStateTag state={run.state} />{run.trial && <Tag tone="warning">Trial</Tag>}<Restricted /></>} />
      <TrialNote text={run.notChecked} />
      <ApprovalEnded text={run.approvalEnded} />
      {run.state !== "DISCARDED" && <StepRail label="Steps of this run" steps={RUN_STEPS} current={runStep(run.state)} />}

      <section ref={next} tabIndex={-1} aria-label="What happens next" className="focus-ring min-w-0 rounded-xl">
      <WorkCard title="What happens next">
        <Facts
          label="Who did what"
          rows={[
            { name: "Started by", value: run.startedBy?.name ?? "-" },
            { name: "Sent for approval by", value: run.sentBy?.name ?? "Not sent" },
            { name: "Approved by", value: approvedText(run) },
            ...(run.paidOn ? [{ name: "Payment recorded", value: `${dayName(run.paidOn)}, ${run.reference}` }] : []),
            ...(run.payBy.length > 0 ? [{ name: "Latest day of payment", value: run.payBy.map((p) => `${stateName(p.state)}: ${dayName(p.day)}`).join("; ") }] : []),
            ...(run.attendanceVersion ? [{ name: "Attendance month used", value: `Version ${run.attendanceVersion}` }] : [])
          ]}
        />
        {run.state === "CALCULATING" && (
          <NoteBox role="status">
            <span className="font-semibold">Being worked out.</span> {progressText(run)}
            <progress className="mt-2 block h-2 w-full accent-primary" aria-label="Progress" max={Math.max(run.total, 1)} value={run.done} />
          </NoteBox>
        )}
        {run.legal && <Problem text={run.legal} />}
        {run.stopped && run.stopped !== run.legal && <Problem text={`The last calculation stopped: ${run.stopped}`} />}
        {run.outOfDate && !run.blockers.some((b) => b.startsWith("Something has changed")) && <Problem text={run.state === "SENT" ? "Something has changed since this was sent, for example a tax declaration. Approving sends it back to be worked out again." : "Something has changed since this was worked out. Work it out again."} />}
        {run.sentBackReason && run.state === "READY" && <NoteBox tone="warn"><span className="font-semibold">Sent back:</span> {run.sentBackReason}</NoteBox>}
        {hint && <NoteBox>{hint}</NoteBox>}
        {run.state === "SENT" && run.can.approve && <NoteBox>Check the totals and the unusual changes, then approve or send back.</NoteBox>}
        {run.blockers.length > 0 && (run.state === "READY" || run.state === "SENT") && (
          <div className="grid gap-1">
            <p className="text-sm font-semibold">In the way</p>
            <ul aria-label="What is in the way" className="list-disc pl-5 text-sm">{run.blockers.map((b) => <li key={b} className="break-words">{b}</li>)}</ul>
          </div>
        )}
        {run.state === "APPROVED" && <NoteBox>Pay outside TimeSphere, then record the day and the reference here. TimeSphere pays nobody.</NoteBox>}
        <Problem text={asking ? null : write.problem} />
        <ActsBar className="flex flex-wrap gap-2">
          {run.can.calculate && <Button className="min-h-[44px]" variant={workedOut ? "outline" : "default"} disabled={write.pending} onClick={() => act(() => hrSalaryApi.calculate(run.id, run.seen), toNext)}>{workedOut ? "Work out again" : "Work out"}</Button>}
          {run.can.send && <Button className="min-h-[44px]" onClick={() => open({ kind: "send" })}>Send for approval</Button>}
          {run.can.approve && <Button className="min-h-[44px]" onClick={() => open({ kind: "approve" })}>Approve…</Button>}
          {run.can.sendBack && <Button variant="outline" className="min-h-[44px]" onClick={() => open({ kind: "back" })}>Send back</Button>}
          {run.can.markPaid && <Button className="min-h-[44px]" onClick={() => open({ kind: "paid" })}>Record payment</Button>}
          {run.can.discard && <Button variant="ghost" className="min-h-[44px]" onClick={() => open({ kind: "discard" })}>Throw away</Button>}
        </ActsBar>
      </WorkCard>
      </section>

      {!workedOut && run.state === "NEW" && <NoteBox>Nothing is worked out yet. The run reads the locked attendance month, the approved pay records and the approved set-up.</NoteBox>}

      {run.totals && (
        <div className="grid min-w-0 items-start gap-4 lg:grid-cols-2">
          <WorkCard title={run.trial ? "Totals of the trial" : "Totals"}>
            <Facts label="Totals" rows={totalsRows(run)} />
          </WorkCard>
          <WorkCard title="By line" order={1}>
            <Facts label="Totals by line" rows={run.totals.byCode.map((c) => ({ name: c.label, value: inr(c.amount) }))} />
          </WorkCard>
        </div>
      )}

      {run.refused.length > 0 && (
        <WorkCard title={`Could not be worked out: ${people(run.refused.length)}`}>
          {leavable.length > 1 && (
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <p className="min-w-0 flex-1 text-sm" aria-live="polite">{`${picked.length} of ${leavable.length} chosen.`}</p>
              <Button variant="outline" className="min-h-[44px]" onClick={() => setChosen(picked.length >= atOnce.length ? [] : atOnce.map((r) => r.userId))}>{chooseLabel(picked.length, atOnce.length, leavable.length)}</Button>
              <Button className="min-h-[44px]" disabled={picked.length === 0 || picked.length > HR_SALARY_LEAVE_OUT_AT_ONCE} onClick={() => open({ kind: "leave", people: picked })}>Leave out chosen</Button>
            </div>
          )}
          <FoldList
            label="Could not be worked out"
            className="divide-y divide-border"
            rows={run.refused.map((r) => (
              <li key={r.userId} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0">
                  <p className="break-words text-sm font-medium">{r.name}</p>
                  <p className="break-words text-sm text-muted-foreground">{r.reason}</p>
                  {access.setup && <SetUpLink code={r.code} name={r.name} />}
                </div>
                {mayNote && r.code !== "OWN" && (
                  <div className="flex flex-wrap items-center gap-3">
                    {leavable.length > 1 && <Check label={`Choose ${r.name}`} checked={chosen.includes(r.userId)} onChange={(on) => setChosen(on ? [...chosen, r.userId] : chosen.filter((x) => x !== r.userId))} />}
                    <Button variant="outline" className="min-h-[44px]" aria-label={`Leave out ${r.name}`} onClick={() => open({ kind: "leave", people: [r] })}>Leave out</Button>
                  </div>
                )}
              </li>
            ))}
          />
        </WorkCard>
      )}

      <RunOutputs run={run} access={access} />

      {(run.settled?.length ?? 0) > 0 && (
        <WorkCard title={`Paid by a final settlement: ${people(run.settled.length)}`}>
          <p className="text-sm text-muted-foreground">This run doesn't pay them for this month.</p>
          <FoldList
            label="Paid by a final settlement"
            className="divide-y divide-border"
            rows={run.settled.map((s) => (
              <li key={s.userId} className="grid min-w-0 gap-1 py-2 text-sm">
                <p className="break-words">{s.name}</p>
                {s.attendance && <AttendanceGap gap={s.attendance} of={s.name} />}
              </li>
            ))}
          />
        </WorkCard>
      )}
      <EarlierRuns earlier={run.earlier ?? []} />
      <ClosedList closed={run.closed} bonuses={run.closedBonuses} />
      <UndecidedList undecided={run.undecided} />

      <LeftOutCard run={run} mayNote={mayNote} self={self} busy={write.pending} onPutBack={(userId) => act(() => hrSalaryApi.note(run.id, userId, { seen: run.seen, code: "LEAVE_OUT", note: "" }))} />

      {workedOut && (
        <WorkCard title="Unusual changes, compared with last month" badge={openNotes(run.unusual) > 0 ? <Tag tone="warning">{`${openNotes(run.unusual)} without a note`}</Tag> : undefined}>
          {run.unusual.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing unusual was found.</p>
          ) : (
            <ul aria-label="Unusual changes" className="grid min-w-0 divide-y divide-border">
              {sortUnusual(run.unusual).map((u) => (
                <li key={`${u.userId}|${u.flag}`} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-2">
                  <div className="min-w-0">
                    <p className="break-words text-sm font-medium">{`${u.name}: ${HR_SALARY_FLAG_LABELS[u.flag]}`}</p>
                    {u.detail && <p className="break-words text-sm">{u.detail}</p>}
                    {reasonText(u) && <p className="break-words text-sm text-muted-foreground">{reasonText(u)}</p>}
                    {u.note && <p className="break-words text-sm">{`Note: ${u.note}`}</p>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {needsNote(u) && <Tag tone="warning">Needs a note</Tag>}
                    {access.prepare && u.flag === "NOT_SETTLED" && u.userId !== self && (run.state === "READY" || run.state === "SENT") && <BeginSettlement name={u.name} exitId={u.exitId} />}
                    {u.flag === "EARLIER_NOT_SETTLED" && u.userId !== self && <ExitLink name={u.name} exitId={u.exitId} />}
                    {mayNote && <Button variant="outline" className="min-h-[44px]" aria-label={`${u.note ? "Change note" : "Write a note"} on ${u.name}: ${HR_SALARY_FLAG_LABELS[u.flag]}`} onClick={() => open({ kind: "note", userId: u.userId, name: u.name, flag: u.flag, detail: u.detail, text: u.note ?? "" })}>{u.note ? "Change note" : "Write a note"}</Button>}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </WorkCard>
      )}

      {workedOut && <RunPeople runId={run.id} version={run.seen} waits={new Map(run.leftOut.flatMap((l) => (l.waits ? [[l.userId, WAITS[l.waits]]] : [])))} />}
      {workedOut && <RunCompare run={run} mayNote={mayNote} onRun={show} />}

      {run.rules.length > 0 && (
        <WorkCard title="Legal rules used">
          <ul className="grid gap-1 text-sm">
            {run.rules.map((r) => <li key={r.id} className="break-words">{`${r.title} (${stateName(r.scope)}, from ${dayName(r.from)})`}{r.withdrawn && <> <Tag tone="destructive">Withdrawn since</Tag></>}</li>)}
          </ul>
        </WorkCard>
      )}

      {asking?.kind === "approve" && <ApproveSheet run={run} saving={write.pending} problem={write.problem} onClose={close} onApprove={(seen, fingerprint) => act(() => hrSalaryApi.approve(run.id, seen, fingerprint), toNext)} />}
      {asking?.kind === "send" && <HrConfirmDialog open title="Send for approval?" body="Somebody who had no hand in this run approves it or sends it back. While it waits, nothing in it can be changed." action="Send" onClose={() => setAsking(null)} onConfirm={() => act(() => hrSalaryApi.send(run.id, run.seen, run.fingerprint ?? ""), toNext)} />}
      <HrConfirmDialog open={asking?.kind === "discard"} title="Throw this run away?" body="Its figures and notes are deleted. Who was left out, and why, stays on record. The month can be started again." action="Throw away" onClose={() => setAsking(null)} onConfirm={() => act(() => hrSalaryApi.discard(run.id, run.seen), toNext)} />
      {asking?.kind === "back" && <ReasonSheet title="Send back" description="The preparer reads this." label="What has to change" action="Send back" saving={write.pending} problem={write.problem} onClose={close} onSubmit={(reason) => act(() => hrSalaryApi.sendBack(run.id, run.seen, reason), toNext)} />}
      {asking?.kind === "leave" && <ReasonSheet title={asking.people.length === 1 ? `Leave ${asking.people[0].name} out` : `Leave ${people(asking.people.length)} out`} description={leaveText(asking.people)} label="Why" action="Leave out" saving={write.pending} problem={write.problem} onClose={close} onSubmit={(note) => act(() => hrSalaryApi.leaveOut(run.id, run.seen, asking.people.map((p) => p.userId), note))} />}
      {asking?.kind === "note" && <ReasonSheet title={`${asking.name}: ${HR_SALARY_FLAG_LABELS[asking.flag]}`} description="The approver sees this note. Don't write amounts in it." about={asking.detail} label="Why this is right" action="Save" optional initial={asking.text} saving={write.pending} problem={write.problem} onClose={close} onSubmit={(note) => act(() => hrSalaryApi.note(run.id, asking.userId, { seen: run.seen, code: asking.flag, note }))} />}
      {asking?.kind === "paid" && <PaidSheet month={run.month} saving={write.pending} problem={write.problem} dayRefused={write.code === "HR_SALARY_STATE"} onDay={write.clear} onClose={close} onSubmit={(paidOn, reference) => act(() => hrSalaryApi.markPaid(run.id, run.seen, paidOn, reference), toNext)} />}
    </div>
  );
}

/** `dayRefused`: the server won't record that day, so its sentence stands beside the date. */
function PaidSheet({ month, saving, problem, dayRefused, onDay, onClose, onSubmit }: Readonly<{ month: string; saving: boolean; problem: string | null; dayRefused: boolean; onDay: () => void; onClose: () => void; onSubmit: (paidOn: string, reference: string) => void }>) {
  const [paidOn, setPaidOn] = useState("");
  const [reference, setReference] = useState("");
  const [tried, setTried] = useState(false);
  const submit = () => {
    setTried(true);
    if (paidOn && reference.trim()) onSubmit(paidOn, reference.trim());
  };
  const guard = useCloseGuard([paidOn, reference], onClose);
  const close = usePhoneFrame() ? guard.close : onClose;
  return (
    <>
      <HrSheetForm title="Record payment" description={`For a payment made outside TimeSphere for ${monthName(month)}. This only records it.`} action="Record" saving={saving} problem={dayRefused ? null : problem} onClose={close} onSubmit={submit}>
        <HrField label="Paid on" required error={(tried && !paidOn ? "Choose a date." : undefined) ?? (dayRefused ? (problem ?? undefined) : undefined)}>{(p) => <Input {...p} type="date" className="min-h-[44px]" min={`${month}-01`} max={today()} value={paidOn} onChange={(e) => { onDay(); setPaidOn(e.target.value); }} />}</HrField>
        <HrField label="Reference of the payment" required error={tried && !reference.trim() ? "Enter the reference." : undefined}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={80} value={reference} onChange={(e) => setReference(e.target.value)} />}</HrField>
      </HrSheetForm>
      {guard.dialog}
    </>
  );
}
