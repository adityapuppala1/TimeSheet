/** Recording one of the two payments, and the confirmation before a settlement is approved. */
import { useState } from "react";
import { HR_SALARY_FLAG_LABELS, HR_SALARY_SETTLEMENT_PART_LABELS, type HrSalarySettlementPart, type HrSalarySettlementPayment, type HrSalarySettlementView } from "@timesheet/shared";
import { dayName, inr, reasonText, sortUnusual, today } from "../../../lib/hr-salary";
import { HrField, HrSheetForm } from "../../people/hr-org-ui";
import { HrSheet } from "../../people/ui";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { ApprovalEnded, Check, Facts, TrialNote } from "../salary-ui";
import { useCloseGuard } from "../use-close-guard";
import { Decided, Refusal } from "./shared";
import { decisionRows } from "./words";

/** `dayRefused`: the server won't record that day, so its sentence stands beside the date. */
export function SettlementPaidSheet({ part, lastDay, name, saving, problem, dayRefused, onDay, onClose, onSubmit }: Readonly<{ part: HrSalarySettlementPart; lastDay: string; name: string; saving: boolean; problem: string | null; dayRefused: boolean; onDay: () => void; onClose: () => void; onSubmit: (paidOn: string, reference: string) => void }>) {
  const [paidOn, setPaidOn] = useState("");
  const [reference, setReference] = useState("");
  const [tried, setTried] = useState(false);
  const guard = useCloseGuard([paidOn, reference], onClose);
  const submit = () => {
    setTried(true);
    if (paidOn && reference.trim()) onSubmit(paidOn, reference.trim());
  };
  return (
    <>
      <HrSheetForm title={`Record payment: ${HR_SALARY_SETTLEMENT_PART_LABELS[part].toLowerCase()}`} description={`For a payment to ${name} made outside TimeSphere. This only records it.`} action="Record" saving={saving} problem={null} onClose={guard.close} onSubmit={submit}>
        <HrField label="Paid on" required error={(tried && !paidOn ? "Choose a date." : undefined) ?? (dayRefused ? (problem ?? undefined) : undefined)}>{(p) => <Input {...p} type="date" className="min-h-[44px]" min={lastDay} max={today()} value={paidOn} onChange={(e) => { onDay(); setPaidOn(e.target.value); }} />}</HrField>
        <HrField label="Reference of the payment" required error={tried && !reference.trim() ? "Enter the reference." : undefined}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={80} value={reference} onChange={(e) => setReference(e.target.value)} />}</HrField>
        <Refusal text={dayRefused ? null : problem} />
      </HrSheetForm>
      {guard.dialog}
    </>
  );
}

export const paymentRows = (payments: readonly HrSalarySettlementPayment[]) =>
  payments.map((p) => ({ name: HR_SALARY_SETTLEMENT_PART_LABELS[p.part], note: p.dueOn ? `Last day ${dayName(p.dueOn)}` : "Last day not worked out yet", value: p.amount === null ? "Not worked out" : inr(p.amount), strong: true }));

/** It approves the settlement as it was when this opened (its `seen` and fingerprint). */
export function SettlementApproveSheet({ view, saving, problem, onClose, onApprove }: Readonly<{ view: HrSalarySettlementView; saving: boolean; problem: string | null; onClose: () => void; onApprove: (seen: number, fingerprint: string) => void }>) {
  const [shown] = useState(view);
  const [read, setRead] = useState(false);
  const run = shown.run;
  const name = shown.person?.name ?? "this person";
  return (
    <HrSheet
      open
      onOpenChange={(o) => !o && !saving && onClose()}
      title={`Approve the final settlement of ${name}?`}
      description="An approved settlement can't be changed."
      footer={
        <>
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={saving} onClick={onClose}>Cancel</Button>
          <Button type="button" className="min-h-[44px]" disabled={!read || saving || !run.fingerprint} onClick={() => onApprove(run.seen, run.fingerprint ?? "")}>
            {saving ? "Approving…" : "Approve these figures"}
          </Button>
        </>
      }
    >
      <div className="grid min-w-0 gap-4">
        <TrialNote text={run.notChecked} />
        <ApprovalEnded text={run.approvalEnded} />
        <Refusal text={problem} />
        <Facts label="Amounts and last days to approve" rows={paymentRows(shown.payments)} />
        {shown.decisions && (
          <section className="grid min-w-0 gap-1">
            <h3 className="text-sm font-semibold">{shown.decidedBy ? `What was decided, by ${shown.decidedBy.name}` : "What was decided"}</h3>
            <Decided label="Decisions to approve" rows={decisionRows(shown.decisions)} />
          </section>
        )}
        {run.unusual.length > 0 && (
          <section className="grid min-w-0 gap-1">
            <h3 className="text-sm font-semibold">Worth a look</h3>
            <ul className="grid min-w-0 divide-y divide-border text-sm">
              {sortUnusual(run.unusual).map((u) => (
                <li key={u.flag} className="break-words py-2">
                  <p className="font-medium">{HR_SALARY_FLAG_LABELS[u.flag]}</p>
                  {u.detail && <p>{u.detail}</p>}
                  <p className="text-xs text-muted-foreground">{[reasonText(u), u.note && `Note: ${u.note}`].filter(Boolean).join(" ")}</p>
                </li>
              ))}
            </ul>
          </section>
        )}
        <p className="text-sm text-muted-foreground">If the locked month counts the attendance differently after the approval, the page of this settlement says so. Nothing is corrected by itself, and corrections of a settlement are not proposed.</p>
        <Check label="I have checked the amounts and the decisions." checked={read} onChange={setRead} />
      </div>
    </HrSheet>
  );
}
