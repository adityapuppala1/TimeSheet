/**
 * One file of an approved month. The server decides whether it can be made: what it refuses is shown in its words. A bank list whose
 * accounts changed since the approval names the people and needs a reason; a bank list of a paid month needs its own tick.
 */
import { useEffect, useId, useRef, useState } from "react";
import type { HrSalaryAccountsChanged, HrSalaryFileMake, HrSalaryFileOffer, HrSalaryFilesView } from "@timesheet/shared";
import { dayName, inr, monthName, stateName } from "../../../lib/hr-salary";
import { hrSalaryFilesApi } from "../../../services/hr-salary-files-api";
import { NoteBox } from "../../exit-work/exit-ui";
import { errorCode, useHrWrite } from "../../joining/use-hr-write";
import { HrField, HR_SELECT_CLASS } from "../../people/hr-org-ui";
import { HrSheet } from "../../people/ui";
import { Button } from "../../ui/button";
import { Textarea } from "../../ui/textarea";
import { ApprovalEnded, Check, TrialNote } from "../salary-ui";
import { useCloseGuard } from "../use-close-guard";
import { Refusal } from "./Refusal";
import { NoAccount } from "./NoAccount";
import { ACCOUNTS_TEXT, NUMBERS_TEXT, PART_LABELS, TWICE_TEXT } from "./words";

function paidWarningOf(view: HrSalaryFilesView, bank: boolean, part: Part | ""): string | null {
  if (!bank) return null;
  if (!view.payments) return view.paidWarning;
  return view.payments.find((p) => p.part === part)?.paidWarning ?? null;
}
const sendLabel = (pending: boolean, confirming: boolean): string => {
  if (pending) return "Making…";
  return confirming ? "Confirm and make the file" : "Make and download";
};

const detailsOf = (error: unknown) => (error as { response?: { data?: { details?: HrSalaryAccountsChanged } } } | null)?.response?.data?.details;
type Part = NonNullable<HrSalaryFileMake["part"]>;

export function MakeFileSheet({ view, offer, onClose, onMade, onStale }: Readonly<{ view: HrSalaryFilesView; offer: HrSalaryFileOffer; onClose: () => void; onMade: (name: string) => void; onStale: () => void }>) {
  const form = useId();
  const [format, setFormat] = useState("");
  const [numbers, setNumbers] = useState(false);
  const [reason, setReason] = useState("");
  const [missing, setMissing] = useState(false);
  const [part, setPart] = useState<Part | "">("");
  const [again, setAgain] = useState(false);
  const [changed, setChanged] = useState<HrSalaryAccountsChanged | null>(null);
  const [accountsReason, setAccountsReason] = useState("");
  const [onceMore, setOnceMore] = useState(false);
  const write = useHrWrite<string>("The file could not be made.");
  // Only what somebody has written is worth asking about.
  const guard = useCloseGuard([reason.trim(), accountsReason.trim()], onClose);
  const accountsBox = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!changed) return;
    const timer = window.setTimeout(() => accountsBox.current?.focus(), 30);
    return () => window.clearTimeout(timer);
  }, [changed]);

  const bank = offer.kind === "BANK";
  const parts = bank ? (view.payments?.filter((p) => Number(p.amount) > 0) ?? null) : null;
  const paid = paidWarningOf(view, bank, part);
  const own = write.code === "HR_SALARY_OWN";
  const blocked = own || (paid !== null && !again) || (parts !== null && part === "") || (changed !== null && accountsReason.trim() === "");

  const send = async (accounts: HrSalaryFileMake["accounts"]): Promise<string> => {
    try {
      return await hrSalaryFilesApi.make(view.runId, offer.kind, view.month, { format: format || null, numbers, reason: numbers ? reason.trim() : "", accounts, afterPayment: paid !== null && again, part: part || null });
    } catch (error) {
      const code = errorCode(error);
      if (code === "HR_SALARY_ACCOUNTS_CHANGED") {
        setChanged(detailsOf(error) ?? null);
        setAccountsReason("");
      }
      // Changed once more since the list was shown: ask again for the list as it is now.
      if (code === "HR_SALARY_CHANGED" && accounts) {
        setOnceMore(true);
        return send(null);
      }
      // Somebody recorded the payment meanwhile: the page has to say so before it can be confirmed.
      if (code === "HR_SALARY_PAID_ALREADY") onStale();
      throw error;
    }
  };
  const submit = () => {
    if (blocked || write.pending) return;
    if (numbers && reason.trim() === "") return setMissing(true);
    write.run(() => send(changed ? { seen: changed.seen, reason: accountsReason.trim() } : null), onMade);
  };
  const chosen = offer.formats.find((f) => f.id === format);
  return (
    <>
      <HrSheet
        open
        onOpenChange={(o) => !o && !write.pending && guard.close()}
        title={`${offer.label}, ${monthName(view.month)}`}
        description="The file is downloaded to this device. It is not sent anywhere, and a downloaded file can't be taken back."
        footer={
          <>
            <Button type="button" variant="outline" className="min-h-[44px]" disabled={write.pending} onClick={guard.close}>Cancel</Button>
            <Button type="submit" form={form} className="min-h-[44px]" disabled={blocked || write.pending}>{sendLabel(write.pending, changed !== null)}</Button>
          </>
        }
      >
        <form id={form} noValidate className="grid min-w-0 gap-3" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <TrialNote text={view.notChecked} />
          <ApprovalEnded text={view.approvalEnded} />
          <NoteBox tone="warn">{view.warning}</NoteBox>
          {parts && (
            <HrField label="Which payment" required help="A final settlement has two payments. A bank list is for one.">
              {(p) => (
                <select {...p} className={HR_SELECT_CLASS} value={part} onChange={(e) => { setPart(e.target.value as Part | ""); setAgain(false); setChanged(null); write.clear(); }}>
                  <option value="">Choose…</option>
                  {parts.map((x) => <option key={x.part} value={x.part}>{[`${PART_LABELS[x.part]}: ${inr(x.amount)}`, x.dueOn && "last day " + dayName(x.dueOn)].filter(Boolean).join(", ")}</option>)}
                </select>
              )}
            </HrField>
          )}
          <HrField label="Layout" help={chosen ? `Official source: ${chosen.source.title}, ${chosen.source.reference}, ${dayName(chosen.source.issuedOn)}.` : "For a person to check. It is no authority's and no bank's layout."}>
            {(p) => (
              <select {...p} className={HR_SELECT_CLASS} value={format} onChange={(e) => { setFormat(e.target.value); write.clear(); }}>
                <option value="">List for checking (not an official format)</option>
                {offer.formats.map((f) => <option key={f.id} value={f.id}>{f.state ? `${f.name} (${stateName(f.state)} only)` : f.name}</option>)}
              </select>
            )}
          </HrField>
          {offer.noAccount && !format && <NoAccount missing={offer.noAccount} />}
          {offer.numbers && (
            <div className="grid min-w-0 gap-1">
              <Check label={`Put in the whole number: ${offer.numbers}`} checked={numbers} disabled={offer.numbersBarred !== null} onChange={(on) => { setNumbers(on); setMissing(false); write.clear(); }} />
              <p className="text-xs text-muted-foreground">{offer.numbersBarred ?? `Without it only the last four characters are shown. ${NUMBERS_TEXT}`}</p>
            </div>
          )}
          {numbers && (
            <HrField label="Why the whole numbers are needed" required error={missing && reason.trim() === "" ? "Say why the whole numbers are needed." : undefined} help={NUMBERS_TEXT}>
              {(p) => <Textarea {...p} maxLength={500} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />}
            </HrField>
          )}
          {paid && (
            <div className="grid min-w-0 gap-1">
              <NoteBox tone="warn" role="status"><span className="font-semibold">{paid}</span> {parts ? "Uploading it again pays it twice." : TWICE_TEXT}</NoteBox>
              <Check label="I need this list although the payment is recorded" checked={again} onChange={setAgain} />
            </div>
          )}
          {changed && (
            <section ref={accountsBox} tabIndex={-1} aria-label="Accounts that changed" className="focus-ring grid min-w-0 gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3">
              {onceMore && <p role="status" className="text-sm font-semibold">The accounts changed once more. Check this new list.</p>}
              <p className="text-sm">{ACCOUNTS_TEXT}</p>
              <ul aria-label="People whose account is another one" className="list-disc pl-5 text-sm font-medium">{changed.people.map((p) => <li key={p.userId} className="break-words">{p.name}</li>)}</ul>
              <HrField label="How these accounts were checked" required help="The file can be confirmed once this is written. It is recorded.">
                {(p) => <Textarea {...p} maxLength={500} rows={3} value={accountsReason} onChange={(e) => setAccountsReason(e.target.value)} />}
              </HrField>
            </section>
          )}
          {write.problem && write.code !== "HR_SALARY_ACCOUNTS_CHANGED" && <Refusal>{write.problem}</Refusal>}
        </form>
      </HrSheet>
      {guard.dialog}
    </>
  );
}
