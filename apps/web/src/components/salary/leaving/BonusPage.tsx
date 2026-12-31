/** /app/people/salary/bonus/:id: the statutory bonus of one accounting year. Notices link here. What may be done comes from the server. */
import { ActsBar } from "../../phone/money/parts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Gift } from "lucide-react";
import { useState } from "react";
import { useParams } from "react-router";
import { HR_SALARY_BONUS_PART, HR_SALARY_BONUS_STATE_LABELS, type HrSalaryBonusPerson, type HrSalaryBonusView } from "@timesheet/shared";
import { dayName, inr, monthName, people } from "../../../lib/hr-salary";
import { BONUS_KEY, BONUSES_KEY, hrSalaryLeavingApi } from "../../../services/hr-salary-leaving-api";
import { SALARY_QUERY } from "../../../services/hr-salary-api";
import { NoteBox, Tag, WorkCard } from "../../exit-work/exit-ui";
import { useHrWrite } from "../../joining/use-hr-write";
import { PayNotFound, Restricted } from "../../pay/pay-ui";
import { HrConfirmDialog, HrLoadError } from "../../people/hr-org-ui";
import { HrPageHeader } from "../../people/ui";
import { HrSheet } from "../../people/ui";
import { Button } from "../../ui/button";
import { Skeleton } from "../../ui/skeleton";
import { ApprovalEnded, Check, Facts, ReasonSheet, TrialNote } from "../salary-ui";
import { BonusDaysCard, BonusDaysDecided, BonusDaysSheet, BonusEverybodyNote, BonusEverybodySheet } from "./BonusDays";
import { BonusEarlier } from "./BonusEarlier";
import { BONUS_LINE_LABELS, BonusPeople } from "./BonusPeople";
import { BonusDecisionsSheet } from "./BonusSheets";
import { BackLink, Decided, isHidden, Refusal, SalaryReader, useFocusTarget } from "./shared";
import { accountingYear, BONUS_TONE, bonusDecisionRows, type Names } from "./words";

export const PeopleSalaryBonusPage = () => <SalaryReader>{() => <Load />}</SalaryReader>;

function Load() {
  const { id = "" } = useParams();
  const q = useQuery({ queryKey: [...BONUS_KEY, id], queryFn: () => hrSalaryLeavingApi.bonus(id), ...SALARY_QUERY });
  if (isHidden(q.error)) return <PayNotFound />;
  if (q.data) return <Bonus view={q.data} reload={() => q.refetch()} />;
  if (q.isError) return <HrLoadError error={q.error} fallback="The bonus could not be loaded." onRetry={() => q.refetch()} />;
  return <Skeleton className="h-64 w-full" aria-busy="true" aria-label="Loading the bonus" />;
}

type Asking = null | { kind: "decide" | "days" | "everybody" | "send" | "approve" | "back" | "discard" } | { kind: "treat"; person: HrSalaryBonusPerson };

function Bonus({ view, reload }: Readonly<{ view: HrSalaryBonusView; reload: () => Promise<unknown> }>) {
  const qc = useQueryClient();
  const [asking, setAsking] = useState<Asking>(null);
  // Somebody chosen in the form is named before the server has answered with them in `named`.
  const [chosen, setChosen] = useState<Names>(new Map());
  const names: Names = new Map([...chosen, ...(view.named ?? []).map((p): [string, string] => [p.userId, p.name])]);
  const onName = (userId: string, name: string) => setChosen((now) => new Map([...now, [userId, name]]));
  const next = useFocusTarget();
  const write = useHrWrite<HrSalaryBonusView>("That did not go through. Try again.");
  const close = () => {
    write.clear();
    setAsking(null);
  };
  const open = (what: Asking) => {
    write.clear();
    setAsking(what);
  };
  const act = (work: () => Promise<HrSalaryBonusView>) =>
    write.run(
      () =>
        work().catch(async (error: unknown) => {
          await reload();
          throw error;
        }),
      (answer) => {
        qc.setQueryData([...BONUS_KEY, view.id], answer);
        qc.removeQueries({ queryKey: BONUSES_KEY });
        setAsking(null);
        next.focus();
      }
    );
  const d = view.decisions;
  const year = accountingYear(view.firstMonth);
  const refused = view.counts.REFUSED;
  return (
    <div className="grid min-w-0 gap-4">
      <BackLink to="/app/people/salary?tab=bonus" label="All bonus years" />
      <HrPageHeader title={`Statutory bonus, ${year}`} icon={Gift} description="People decide the percent and who gets none. The usual salary run pays it." actions={<><Tag tone={BONUS_TONE[view.state]}>{HR_SALARY_BONUS_STATE_LABELS[view.state]}</Tag>{view.trial && <Tag tone="warning">Trial</Tag>}<Restricted /></>} />
      <TrialNote text={view.notChecked} />
      <ApprovalEnded text={view.approvalEnded ?? null} />

      <section ref={next.ref} tabIndex={-1} aria-label="What happens next" className="focus-ring min-w-0 rounded-xl">
        <WorkCard title="What happens next">
          <Facts
            label="Who did what"
            rows={[
              { name: "Started by", value: view.startedBy?.name ?? "-" },
              { name: "Decisions by", value: view.decidedBy?.name ?? "Not entered" },
              { name: "Sent for approval by", value: view.sentBy?.name ?? "Not sent" },
              { name: "Approved by", value: view.approvedBy ? [view.approvedBy.name, view.approvedAt && dayName(view.approvedAt)].filter(Boolean).join(", ") : "Not approved" }
            ]}
          />
          {view.stopped && <NoteBox tone="warn" role="alert">{view.stopped}</NoteBox>}
          {view.sentBackReason && view.state === "READY" && <NoteBox tone="warn"><span className="font-semibold">Sent back:</span> {view.sentBackReason}</NoteBox>}
          {view.approveBarred && <NoteBox>{view.approveBarred}</NoteBox>}
          {view.decideBarred && <NoteBox>{view.decideBarred}</NoteBox>}
          {view.blockers.length > 0 && (
            <div className="grid gap-1">
              <p className="text-sm font-semibold">In the way</p>
              <ul aria-label="What is in the way" className="list-disc pl-5 text-sm">{view.blockers.map((b) => <li key={b} className="break-words">{b}</li>)}</ul>
            </div>
          )}
          {view.state === "APPROVED" && d && <NoteBox>{`Approved. The salary run of ${monthName(d.payMonth)} pays it, under the pay line "${HR_SALARY_BONUS_PART}". Somebody who has left is refused by that run: a payroll professional has to decide.`}</NoteBox>}
          {view.state === "DISCARDED" && <p className="text-sm">This was thrown away. What was decided stays on record, and the year can be started again.</p>}
          <Refusal text={asking ? null : write.problem} />
          <ActsBar className="flex flex-wrap gap-2">
            {view.can.decide && <Button className="min-h-[44px]" variant={d ? "outline" : "default"} onClick={() => open({ kind: "decide" })}>{d ? "Change decisions" : "Enter decisions"}</Button>}
            {view.can.calculate && <Button className="min-h-[44px]" variant={view.state === "NEW" ? "default" : "outline"} aria-disabled={write.pending || undefined} onClick={() => act(() => hrSalaryLeavingApi.actOnBonus(view.id, "calculate", view.seen))}>{view.state === "NEW" ? "Work out" : "Work out again"}</Button>}
            {view.can.send && <Button className="min-h-[44px]" onClick={() => open({ kind: "send" })}>Send for approval</Button>}
            {view.can.approve && <Button className="min-h-[44px]" onClick={() => open({ kind: "approve" })}>Approve…</Button>}
            {view.can.sendBack && <Button variant="outline" className="min-h-[44px]" onClick={() => open({ kind: "back" })}>Send back</Button>}
            {view.can.discard && <Button variant="ghost" className="min-h-[44px]" onClick={() => open({ kind: "discard" })}>Throw away</Button>}
          </ActsBar>
        </WorkCard>
      </section>

      <BonusDaysCard view={view} onDecide={() => open({ kind: "days" })} onEverybody={() => open({ kind: "everybody" })} />

      {view.totals && (
        <WorkCard title={view.trial ? "Totals of the trial" : "Totals"}>
          <Facts label="Totals" rows={[{ name: "Bonus", value: inr(view.totals.bonus) }, { name: "Paid during the year and taken off", value: inr(view.totals.paidDuringYear) }, { name: "To pay", value: inr(view.totals.toPay), strong: true }]} />
          <Facts label="People by result" rows={(Object.keys(BONUS_LINE_LABELS) as Array<keyof typeof BONUS_LINE_LABELS>).map((s) => ({ name: BONUS_LINE_LABELS[s], value: people(view.counts[s]) }))} />
          {refused > 0 && <NoteBox tone="warn">{`${people(refused)} could not be worked out. Show "Could not be worked out" below to read why.`}</NoteBox>}
        </WorkCard>
      )}

      <WorkCard title="What people decided">
        {d ? <Decided label="Decisions" rows={bonusDecisionRows(d, names)} /> : <p className="text-sm text-muted-foreground">{view.state === "DISCARDED" ? "Nothing had been decided." : "Nothing is entered yet. All twelve months have to be approved before the year can be worked out."}</p>}
        <BonusEverybodyNote view={view} />
      </WorkCard>
      <BonusEarlier earlier={view.earlier ?? []} names={names} />

      {view.state !== "NEW" && view.state !== "DISCARDED" && <BonusPeople id={view.id} version={view.seen} mayTreat={view.can.decide && d !== null} onTreat={(person) => open({ kind: "treat", person })} />}

      {view.rules.length > 0 && (
        <WorkCard title="Legal rules used">
          <ul className="grid gap-1 text-sm">{view.rules.map((r) => <li key={r.id} className="break-words">{`${r.title}, ${r.reference}`}</li>)}</ul>
        </WorkCard>
      )}

      {asking?.kind === "decide" && <BonusDecisionsSheet view={view} names={names} onName={onName} saving={write.pending} problem={write.problem} onClose={close} onSave={(seen, decisions) => act(() => hrSalaryLeavingApi.decideBonus(view.id, seen, decisions))} />}
      {asking?.kind === "days" && d && <BonusDaysSheet view={view} decisions={d} saving={write.pending} problem={write.problem} onClose={close} onSave={(seen, decisions) => act(() => hrSalaryLeavingApi.decideBonus(view.id, seen, decisions))} />}
      {asking?.kind === "everybody" && d && <BonusEverybodySheet view={view} decisions={d} saving={write.pending} problem={write.problem} onClose={close} onSave={(seen, decisions) => act(() => hrSalaryLeavingApi.decideBonus(view.id, seen, decisions))} />}
      {asking?.kind === "treat" && d && (
        <ReasonSheet
          guarded
          title={`Leave ${asking.person.name} out`}
          description="They get no bonus for this year. For another minimum wage instead, use Change decisions. Saving clears the figures until the year is worked out again."
          label="Why"
          action="Leave out"
          saving={write.pending}
          problem={write.problem}
          onClose={close}
          onSubmit={(note) => act(() => hrSalaryLeavingApi.decideBonus(view.id, view.seen, { ...d, people: [...d.people.filter((p) => p.userId !== asking.person.userId), { userId: asking.person.userId, leftOut: true, minimumWage: null, note }] }))}
        />
      )}
      {asking?.kind === "approve" && <ApproveBonus view={view} names={names} saving={write.pending} problem={write.problem} onClose={close} onApprove={(seen) => act(() => hrSalaryLeavingApi.actOnBonus(view.id, "approve", seen))} />}
      <HrConfirmDialog open={asking?.kind === "send"} title="Send for approval?" body="Somebody who had no hand in this bonus and gets none of it approves it or sends it back." action="Send" onClose={() => setAsking(null)} onConfirm={() => act(() => hrSalaryLeavingApi.actOnBonus(view.id, "send", view.seen))} />
      <HrConfirmDialog open={asking?.kind === "discard"} title="Throw this bonus away?" body="Its figures are deleted. What was decided stays on record. The year can be started again." action="Throw away" onClose={() => setAsking(null)} onConfirm={() => act(() => hrSalaryLeavingApi.actOnBonus(view.id, "discard", view.seen))} />
      {asking?.kind === "back" && <ReasonSheet guarded title="Send back" description="The preparer reads this." label="What has to change" action="Send back" saving={write.pending} problem={write.problem} onClose={close} onSubmit={(reason) => act(() => hrSalaryLeavingApi.sendBonusBack(view.id, view.seen, reason))} />}
    </div>
  );
}

/** It approves the year as it was when this opened. */
function ApproveBonus({ view, names, saving, problem, onClose, onApprove }: Readonly<{ view: HrSalaryBonusView; names: Names; saving: boolean; problem: string | null; onClose: () => void; onApprove: (seen: number) => void }>) {
  const [shown] = useState(view);
  const [read, setRead] = useState(false);
  return (
    <HrSheet
      open
      onOpenChange={(o) => !o && !saving && onClose()}
      title={`Approve the bonus of ${accountingYear(shown.firstMonth)}?`}
      description="At the approval everything is worked out again. If anything is different, it goes back to be worked out."
      footer={
        <>
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={saving} onClick={onClose}>Cancel</Button>
          <Button type="button" className="min-h-[44px]" disabled={!read || saving} onClick={() => onApprove(shown.seen)}>{saving ? "Approving…" : "Approve these figures"}</Button>
        </>
      }
    >
      <div className="grid min-w-0 gap-4">
        <TrialNote text={shown.notChecked} />
        <ApprovalEnded text={shown.approvalEnded ?? null} />
        <Refusal text={problem} />
        {shown.totals && <Facts label="Totals to approve" rows={[{ name: "People with a bonus", value: String(shown.counts.DUE) }, { name: "Nothing by the rule", value: String(shown.counts.NONE) }, { name: "Left out", value: String(shown.counts.LEFT_OUT) }, { name: "To pay", value: inr(shown.totals.toPay), strong: true }]} />}
        <BonusDaysDecided view={shown} />
        <BonusEverybodyNote view={shown} />
        {shown.decisions && <Decided label="Decisions to approve" rows={bonusDecisionRows(shown.decisions, names)} />}
        <BonusEarlier earlier={shown.earlier ?? []} names={names} />
        <Check label="I have checked the totals and the decisions." checked={read} onChange={setRead} />
      </div>
    </HrSheet>
  );
}
