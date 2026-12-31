/** One expense of a claim, with its receipts ("Add receipt" in the mock S.exp). Saving saves the claim. */
import { useMutation } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import { useId, useRef, useState } from "react";
import { HR_RECEIPTS_PER_LINE, hrExpenseLineSchema, type HrExpenseLineInput, type HrExpenseLineView, type HrExpenseOptions, type HrReceiptFill } from "@timesheet/shared";
import { fieldErrors } from "../../lib/hr-organisation";
import { todayKey } from "../../lib/hr-support";
import { serverMessage } from "../../lib/payroll";
import { hrExpensesApi } from "../../services/hr-expenses-api";
import { HrField, HrSheetForm, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { CameraButton, PhoneFirst } from "../phone/me/when";
import { FileField, ReceiptFill, SupportAiCard } from "./support-ui";

const NOT_READ = "The receipt could not be read. Type the details yourself.";
const nothingRead = (v: HrReceiptFill) => !v.merchant && !v.date && !v.amount;

export function HrExpenseLineSheet({
  claimId,
  options,
  line,
  initial,
  currency,
  hasProject,
  saving,
  problem,
  onClose,
  onSave,
  onRemoveReceipt,
  onOpenReceipt
}: Readonly<{
  /** null until the claim has been saved once: reading a receipt needs a saved claim. */
  claimId: string | null;
  options: HrExpenseOptions;
  /** The saved line being changed, or null for a new one. */
  line: HrExpenseLineView | null;
  /** Values read from a receipt, to check. */
  initial?: Partial<HrExpenseLineInput>;
  currency: string;
  hasProject: boolean;
  saving: boolean;
  problem: string | null;
  onClose: () => void;
  onSave: (line: HrExpenseLineInput, files: File[]) => void;
  onRemoveReceipt: (receiptId: string) => void;
  onOpenReceipt: (receiptId: string, name: string) => void;
}>) {
  const ids = useId();
  const [id] = useState(() => line?.id ?? crypto.randomUUID());
  // A new expense starts with today; a date read from the receipt replaces it unless one was typed.
  const [date, setDate] = useState(initial?.date ?? line?.date ?? todayKey());
  const dateTyped = useRef(Boolean(line || initial?.date));
  const [categoryId, setCategoryId] = useState(line?.categoryId ?? "");
  const [amount, setAmount] = useState(initial?.amount ?? line?.amount ?? "");
  const [code, setCode] = useState(initial?.currency ?? line?.currency ?? currency);
  const [units, setUnits] = useState(line?.units ?? "");
  const [note, setNote] = useState(initial?.note ?? line?.note ?? "");
  const [billable, setBillable] = useState(line?.billable ?? false);
  const [files, setFiles] = useState<File[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const categories = options.categories.filter((c) => !c.archived || c.id === line?.categoryId);
  const category = categories.find((c) => c.id === categoryId);
  const unit = category?.unit ?? null;
  const receipts = line?.receipts ?? [];
  /** The currency is filled in beforehand, so it only follows the receipt while neither it nor the amount was typed. */
  const moneyTyped = useRef(Boolean(line || initial?.amount));
  const read = useMutation({
    mutationFn: ({ claim, file }: { claim: string; file: File }) => hrExpensesApi.readFile(claim, categoryId || null, file),
    gcTime: 0,
    onSuccess: (v) => {
      // Only fills what is still empty: what was typed, also while waiting, stays.
      if (v.date && !dateTyped.current) setDate(v.date);
      if (v.amount) setAmount((now) => now || v.amount!);
      if (v.currency && !moneyTyped.current) setCode(v.currency);
      if (v.merchant) setNote((now) => now || v.merchant.slice(0, 300));
    }
  });
  const offerRead = !line && options.readReceipt && !category?.health && files.length > 0;
  const chooseFiles = (next: File[]) => {
    if (next[0] !== files[0]) read.reset();
    setFiles(next);
  };
  const room = Math.max(0, HR_RECEIPTS_PER_LINE - receipts.length);

  const submit = () => {
    const parsed = hrExpenseLineSchema.safeParse({ id, date, categoryId, amount, currency: code, units: unit && units.trim() ? units.trim() : null, note, reason: line?.reason ?? "", billable: hasProject && billable });
    if (!parsed.success) return setErrors(fieldErrors(parsed.error.issues));
    setErrors({});
    onSave(parsed.data, files);
  };

  return (
    <HrSheetForm title={line ? "Change expense" : "Add receipt"} onClose={onClose} onSubmit={submit} saving={saving} problem={problem} action={line ? "Save expense" : "Add expense"}>
      <PhoneFirst
        then={
          <>
      <HrField label="Category" required error={errors.categoryId}>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">Choose a category</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        )}
      </HrField>
      <HrField label="Date" required error={errors.date}>{(p) => <Input {...p} type="date" max={todayKey()} className="min-h-[44px]" value={date} onChange={(e) => { dateTyped.current = true; setDate(e.target.value); }} />}</HrField>
          </>
        }
        first={
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_7rem] gap-3">
        <HrField label="Amount" required error={errors.amount}>{(p) => <Input {...p} inputMode="decimal" autoComplete="off" className="min-h-[44px] tabular-nums" value={amount} onChange={(e) => { moneyTyped.current = true; setAmount(e.target.value); }} />}</HrField>
        <HrField label="Currency" required error={errors.currency}>{(p) => <Input {...p} autoComplete="off" maxLength={3} className="min-h-[44px] uppercase" value={code} onChange={(e) => { moneyTyped.current = true; setCode(e.target.value.toUpperCase()); }} />}</HrField>
      </div>
        }
      />
      {unit && <HrField label={`Number of ${unit}${unit === "km" ? "" : "s"}`} error={errors.units}>{(p) => <Input {...p} inputMode="decimal" className="min-h-[44px]" value={units} onChange={(e) => setUnits(e.target.value)} />}</HrField>}
      <HrField label="Note" error={errors.note}>{(p) => <Input {...p} maxLength={300} className="min-h-[44px]" value={note} onChange={(e) => setNote(e.target.value)} />}</HrField>
      {hasProject && (
        <div className="flex min-h-[44px] items-center gap-3">
          <Checkbox id={`${ids}-bill`} checked={billable} onCheckedChange={(v) => setBillable(v === true)} />
          <Label htmlFor={`${ids}-bill`}>Bill this to the client</Label>
        </div>
      )}
      {receipts.length > 0 && (
        <ul className="grid min-w-0 gap-2" aria-label="Attached receipts">
          {receipts.map((r) => (
            <li key={r.id} className="flex min-w-0 flex-wrap items-center gap-2">
              <Button type="button" variant="outline" className="h-auto min-h-[44px] min-w-0 flex-1 justify-start whitespace-normal break-all text-left" onClick={() => onOpenReceipt(r.id, r.name)}>{r.name}</Button>
              <Button type="button" variant="ghost" className="min-h-[44px]" aria-label={`Remove ${r.name}`} disabled={saving} onClick={() => onRemoveReceipt(r.id)}>Remove</Button>
            </li>
          ))}
        </ul>
      )}
      <CameraButton files={files} onChange={chooseFiles} max={room} />
      {room > 0 && <FileField files={files} onChange={chooseFiles} max={room} />}
      {offerRead && !claimId && <p className="text-sm text-muted-foreground">Save the claim as a draft first, and AI can read the receipt for you.</p>}
      {offerRead && claimId && (
        <div className="grid min-w-0 gap-2" aria-live="polite">
          <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={read.isPending} onClick={() => read.mutate({ claim: claimId, file: files[0] })}>
            <Sparkles className="mr-1.5 h-4 w-4" aria-hidden="true" />
            {read.isPending ? "Reading..." : "Read from receipt"}
          </Button>
          {read.isError && <p role="alert" className="text-sm text-destructive">{serverMessage(read.error, NOT_READ)}</p>}
          {read.data && nothingRead(read.data) && <p role="alert" className="text-sm text-destructive">{NOT_READ}</p>}
          {read.data && !nothingRead(read.data) && (
            <SupportAiCard title="Read from your receipt" source="Empty fields were filled. Check them before you add the expense.">
              <ReceiptFill value={read.data} />
            </SupportAiCard>
          )}
        </div>
      )}
    </HrSheetForm>
  );
}
