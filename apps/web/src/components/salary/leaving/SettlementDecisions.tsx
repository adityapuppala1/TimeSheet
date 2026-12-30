/**
 * What people decide about a settlement, each with a written reason, all at once. Nothing is chosen beforehand: what the records say is
 * shown as a suggestion that has to be taken on purpose, and whether gratuity is held back or service was broken is never suggested.
 */
import { useState } from "react";
import {
  HR_SALARY_LEAVING_LABELS,
  hrSalaryLeavingReasons,
  hrSalaryRecoveryGrounds,
  hrSalarySettlementDecideSchema,
  type HrSalarySettlementDecisions,
  type HrSalarySettlementView
} from "@timesheet/shared";
import { fieldErrors } from "../../../lib/hr-organisation";
import { inr, RECOVERY_LABELS } from "../../../lib/hr-salary";
import { HrField, HrSheetForm, HR_SELECT_CLASS } from "../../people/hr-org-ui";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Textarea } from "../../ui/textarea";
import { useCloseGuard } from "../use-close-guard";
import { Refusal } from "./shared";
import { paidLeaveBefore, taxFreeBefore } from "./words";

const yesNo = (v: boolean | undefined) => {
  if (v === undefined) return "";
  return v ? "YES" : "NO";
};
function draftOf(d: HrSalarySettlementDecisions | null) {
  return {
    reason: d?.service.reason ?? "",
    fixedTerm: yesNo(d?.service.fixedTerm),
    noBreaks: yesNo(d?.service.noBreaks),
    piece: yesNo(d?.service.pieceRatedOrSeasonal),
    serviceNote: d?.service.note ?? "",
    held: d?.gratuityHeldBack.kind ?? "",
    heldAmount: d?.gratuityHeldBack.amount ?? "",
    heldNote: d?.gratuityHeldBack.note ?? "",
    notice: d?.notice.kind ?? "",
    noticeDays: d && d.notice.kind !== "NONE" ? String(d.notice.days) : "",
    ground: d?.notice.ground ?? "",
    noticeNote: d?.notice.note ?? "",
    leaveDays: d ? String(d.leave.halfDays / 2) : "",
    leaveNote: d?.leave.note ?? "",
    average: d?.taxFree.averageSalary ?? "",
    gratuityBefore: d?.taxFree.gratuityUsedBefore ?? "",
    leaveBefore: d?.taxFree.leaveUsedBefore ?? "",
    taxNote: d?.taxFree.note ?? ""
  };
}
type Draft = ReturnType<typeof draftOf>;

/** Days counted in halves. Anything else is sent as it is, so the schema refuses it. */
const halves = (text: string): number => (/^\d{1,3}(\.[05])?$/.test(text.trim()) ? Number(text) * 2 : Number.NaN);
const whole = (text: string): number => (/^\d+$/.test(text.trim()) ? Number(text) : Number.NaN);

/** The choices nobody has made yet, by the path of the field. */
function unchosen(d: Draft): Record<string, string> {
  const out: Record<string, string> = {};
  const fields = { "service.reason": d.reason, "service.fixedTerm": d.fixedTerm, "service.noBreaks": d.noBreaks, "service.pieceRatedOrSeasonal": d.piece, "gratuityHeldBack.kind": d.held, "notice.kind": d.notice };
  for (const [path, value] of Object.entries(fields)) if (value === "") out[path] = "Choose an answer.";
  return out;
}
function bodyOf(d: Draft) {
  const none = d.notice === "NONE";
  return {
    service: { reason: d.reason, fixedTerm: d.fixedTerm === "YES", noBreaks: d.noBreaks === "YES", pieceRatedOrSeasonal: d.piece === "YES", note: d.serviceNote },
    gratuityHeldBack: { kind: d.held, amount: d.held === "PART" ? d.heldAmount.trim() : null, note: d.held === "NONE" ? "" : d.heldNote },
    notice: { kind: d.notice, days: none ? 0 : whole(d.noticeDays), ground: d.notice === "TAKE" ? d.ground || null : null, note: d.noticeNote },
    leave: { halfDays: halves(d.leaveDays), note: d.leaveNote },
    taxFree: { averageSalary: d.average.trim(), gratuityUsedBefore: d.gratuityBefore.trim(), leaveUsedBefore: d.leaveBefore.trim(), note: d.taxNote }
  };
}

export function DecisionsSheet({ view, saving, problem, onClose, onSave }: Readonly<{ view: HrSalarySettlementView; saving: boolean; problem: string | null; onClose: () => void; onSave: (seen: number, decisions: HrSalarySettlementDecisions) => void }>) {
  // The settlement as it was when this opened: what changed since is refused by the server instead of being overwritten unread.
  const [seen] = useState(view.run.seen);
  const [d, setD] = useState(() => draftOf(view.decisions));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const guard = useCloseGuard(d, onClose);
  const set = (patch: Partial<Draft>) => setD((now) => ({ ...now, ...patch }));
  const submit = () => {
    const missing = unchosen(d);
    const parsed = hrSalarySettlementDecideSchema.safeParse({ seen, decisions: bodyOf(d) });
    if (parsed.success && Object.keys(missing).length === 0) {
      setErrors({});
      return onSave(seen, parsed.data.decisions);
    }
    const found = parsed.success ? {} : fieldErrors(parsed.error.issues.map((i) => ({ path: i.path.slice(1), message: i.message })));
    setErrors({ ...found, ...missing });
    window.setTimeout(() => document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0);
  };
  const count = Object.keys(errors).length;
  const choice = (label: string, path: string, value: string, onValue: (v: string) => void, options: ReadonlyArray<[string, string]>, help?: string) => (
    <HrField label={label} required error={errors[path]} help={help}>
      {(p) => (
        <select {...p} className={HR_SELECT_CLASS} value={value} onChange={(e) => onValue(e.target.value)}>
          <option value="">Choose…</option>
          {options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
        </select>
      )}
    </HrField>
  );
  const input = (label: string, path: string, value: string, onValue: (v: string) => void, help?: string) => (
    <HrField label={label} required error={errors[path]} help={help}>{(p) => <Input {...p} className="min-h-[44px]" inputMode="decimal" autoComplete="off" value={value} onChange={(e) => onValue(e.target.value)} />}</HrField>
  );
  const why = (label: string, path: string, value: string, onValue: (v: string) => void) => (
    <HrField label={label} required error={errors[path]}>{(p) => <Textarea {...p} maxLength={500} rows={3} value={value} onChange={(e) => onValue(e.target.value)} />}</HrField>
  );
  const suggestion = (text: string | null, use: () => void, name: string) =>
    text === null ? null : (
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
        <p className="min-w-0 break-words text-muted-foreground">{`Suggestion from the records: ${text}`}</p>
        <Button type="button" variant="outline" className="min-h-[44px]" aria-label={`Use it: the suggestion for ${name}`} onClick={use}>Use it</Button>
      </div>
    );
  const s = view.suggested;
  const free = taxFreeBefore(view.earlier);
  const yesNoOptions: Array<[string, string]> = [["YES", "Yes"], ["NO", "No"]];
  return (
    <>
      <HrSheetForm title="Decisions about this settlement" description="People decide these. Write why: the approver reads it, and an authority may ask." action="Save decisions" saving={saving} problem={null} onClose={guard.close} onSubmit={submit}>
        {count > 0 && <p role="alert" className="text-sm text-destructive">{`${count} ${count === 1 ? "answer needs" : "answers need"} a look. Each is marked below.`}</p>}
        <fieldset className="grid min-w-0 gap-3">
          <legend className="mb-1 text-sm font-semibold">Service</legend>
          {choice("Why they leave", "service.reason", d.reason, (reason) => set({ reason: reason as Draft["reason"] }), hrSalaryLeavingReasons.map((r) => [r, HR_SALARY_LEAVING_LABELS[r]]))}
          {suggestion(s.reason && HR_SALARY_LEAVING_LABELS[s.reason], () => set({ reason: s.reason! }), "why they leave")}
          {choice("Employed for a fixed term", "service.fixedTerm", d.fixedTerm, (fixedTerm) => set({ fixedTerm }), yesNoOptions)}
          {choice("Somebody has checked the service for breaks", "service.noBreaks", d.noBreaks, (noBreaks) => set({ noBreaks }), yesNoOptions, "The program doesn't check for breaks in service. Without this check there is no settlement.")}
          {choice("Paid by the piece or hour, or only for a season", "service.pieceRatedOrSeasonal", d.piece, (piece) => set({ piece }), yesNoOptions, "Not supported: with Yes the settlement is refused.")}
          {why("How the reason and the service were checked", "service.note", d.serviceNote, (serviceNote) => set({ serviceNote }))}
        </fieldset>
        <fieldset className="grid min-w-0 gap-3">
          <legend className="mb-1 text-sm font-semibold">Gratuity</legend>
          {choice("Gratuity held back", "gratuityHeldBack.kind", d.held, (held) => set({ held: held as Draft["held"] }), [["NONE", "None"], ["ALL", "All of it"], ["PART", "Part of it"]])}
          {d.held === "PART" && input("Amount held back, rupees", "gratuityHeldBack.amount", d.heldAmount, (heldAmount) => set({ heldAmount }))}
          {(d.held === "ALL" || d.held === "PART") && why("Why, and which decision it rests on", "gratuityHeldBack.note", d.heldNote, (heldNote) => set({ heldNote }))}
        </fieldset>
        <fieldset className="grid min-w-0 gap-3">
          <legend className="mb-1 text-sm font-semibold">Notice</legend>
          {choice("Notice pay", "notice.kind", d.notice, (notice) => set({ notice: notice as Draft["notice"] }), [["NONE", "Neither paid nor taken"], ["PAY", "The company pays for days of notice"], ["TAKE", "Days they did not serve are taken from the pay"]])}
          {s.noticeDaysShort !== null && <p className="text-sm text-muted-foreground">{`Suggestion from the records: the last working day is ${s.noticeDaysShort} days before the end of the notice period.`}</p>}
          {(d.notice === "PAY" || d.notice === "TAKE") && input("Days of notice", "notice.days", d.noticeDays, (noticeDays) => set({ noticeDays }))}
          {d.notice === "TAKE" && choice("Ground for taking it from the pay", "notice.ground", d.ground, (ground) => set({ ground: ground as Draft["ground"] }), hrSalaryRecoveryGrounds.map((g) => [g, RECOVERY_LABELS[g] ?? g]))}
          {why("Why notice is paid, taken or neither", "notice.note", d.noticeNote, (noticeNote) => set({ noticeNote }))}
        </fieldset>
        <fieldset className="grid min-w-0 gap-3">
          <legend className="mb-1 text-sm font-semibold">Unused leave</legend>
          {input("Days of unused leave to pay", "leave.halfDays", d.leaveDays, (leaveDays) => set({ leaveDays }), "Whole or half days, for example 12.5. Enter 0 for none.")}
          {paidLeaveBefore(view) && <p className="break-words text-sm text-muted-foreground">An earlier settlement has paid unused leave, and the records may still hold it. A person has to work out the days and enter them.</p>}
          {suggestion(s.leaveDays === null ? null : `${s.leaveDays} days of leave that can be paid`, () => set({ leaveDays: String(s.leaveDays) }), "unused leave")}
          {why("How the unused leave was found", "leave.note", d.leaveNote, (leaveNote) => set({ leaveNote }))}
        </fieldset>
        <fieldset className="grid min-w-0 gap-3">
          <legend className="mb-1 text-sm font-semibold">For the parts free of tax</legend>
          {input("Average salary as the exemption means it, rupees", "taxFree.averageSalary", d.average, (average) => set({ average }), "A person works this out.")}
          {free.unknown && <p className="break-words text-sm text-muted-foreground">How much was free of tax up to an earlier settlement here is not known here any more. A person has to find it out and enter it.</p>}
          {input("Tax-free gratuity used before, rupees", "taxFree.gratuityUsedBefore", d.gratuityBefore, (gratuityBefore) => set({ gratuityBefore }))}
          {suggestion(free.gratuity && `${inr(free.gratuity)} of gratuity, up to an earlier settlement here`, () => set({ gratuityBefore: free.gratuity! }), "tax-free gratuity used before")}
          {input("Tax-free leave pay used before, rupees", "taxFree.leaveUsedBefore", d.leaveBefore, (leaveBefore) => set({ leaveBefore }))}
          {suggestion(free.leave && `${inr(free.leave)} of leave pay, up to an earlier settlement here`, () => set({ leaveBefore: free.leave! }), "tax-free leave pay used before")}
          {why("Where these amounts come from", "taxFree.note", d.taxNote, (taxNote) => set({ taxNote }))}
        </fieldset>
        <Refusal text={problem} />
      </HrSheetForm>
      {guard.dialog}
    </>
  );
}
