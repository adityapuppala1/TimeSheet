/** One expense of a claim, with its receipts ("Add receipt" in the mock S.exp). Saving saves the claim. */
import { useMutation } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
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
const READ_HERE = "Read from the receipt";
const nothingRead = (v: HrReceiptFill) => !v.merchant && !v.date && !v.amount;
function sheetTitle(scan: boolean, saved: boolean): string {
  if (scan) return "Scan a receipt";
  return saved ? "Change expense" : "Add receipt";
}

export function HrExpenseLineSheet({
  claimId,
  options,
  line,
  initial,
  scan = false,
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
  /** "Scan a receipt": category and photo come first, it is read by itself, and only what the reader is sure of is filled in. */
  scan?: boolean;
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
  // A scan starts with no date: today in the field would look like a date that was read.
  const [date, setDate] = useState(initial?.date ?? line?.date ?? (scan ? "" : todayKey()));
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
  /** The fields that hold what was read, and that nobody has typed over. */
  const [fromReceipt, setFromReceipt] = useState<ReadonlySet<string>>(() => new Set<string>());
  const typed = (field: string) => setFromReceipt((now) => (now.has(field) ? new Set([...now].filter((f) => f !== field)) : now));
  const readHelp = (field: string) => (fromReceipt.has(field) ? READ_HERE : undefined);
  /** The file the answer has to be about, and the one a scan has asked about already. */
  const wanted = useRef<File | undefined>(undefined);
  const asked = useRef<File | undefined>(undefined);
  /** A scan: a value the reader is unsure of stays empty, and an amount read never takes the claim's currency by itself. */
  const fillScanned = (v: HrReceiptFill) => {
    const sure = (field: HrReceiptFill["unclear"][number]) => (v.unclear.includes(field) ? null : v[field] || null);
    const [day, sum, code, shop] = [sure("date"), sure("amount"), sure("currency"), sure("merchant")];
    const filled = new Set<string>();
    if (day && !dateTyped.current) {
      setDate(day);
      filled.add("date");
    }
    if (!moneyTyped.current) {
      setAmount(sum ?? "");
      setCode(code ?? (sum ? "" : currency));
      if (sum) filled.add("amount");
      if (code) filled.add("currency");
    }
    if (shop && !note) {
      setNote(shop.slice(0, 300));
      filled.add("note");
    }
    setFromReceipt(filled);
  };
  const read = useMutation({
    mutationFn: ({ claim, file, kind }: { claim: string | null; file: File; kind: string }) => (claim === null ? hrExpensesApi.scanFile(kind, file) : hrExpensesApi.readFile(claim, kind || null, file)),
    gcTime: 0,
    onSuccess: (v, { file }) => {
      if (file !== wanted.current) return;
      if (scan) return fillScanned(v);
      // Only fills what is still empty: what was typed, also while waiting, stays.
      if (v.date && !dateTyped.current) setDate(v.date);
      if (v.amount) setAmount((now) => now || v.amount!);
      if (v.currency && !moneyTyped.current) setCode(v.currency);
      if (v.merchant) setNote((now) => now || v.merchant.slice(0, 300));
    }
  });
  // An amount typed by hand keeps its currency; a receipt that is sure of another one is still told.
  const readCurrency = read.data && !read.data.unclear.includes("currency") ? read.data.currency : "";
  const otherCurrency = moneyTyped.current && readCurrency && readCurrency !== code ? readCurrency : null;
  const currencyHelp = (): string | undefined => {
    if (fromReceipt.has("currency")) return "As on the receipt";
    return otherCurrency ? `The receipt is in ${otherCurrency}` : undefined;
  };
  const offerRead = !scan && !line && options.readReceipt && !category?.health && files.length > 0;
  const chooseFiles = (next: File[]) => {
    if (next[0] !== files[0]) {
      read.reset();
      // What the other receipt said goes with it.
      if (fromReceipt.has("date")) setDate("");
      if (fromReceipt.has("amount")) setAmount("");
      if (fromReceipt.has("currency") || fromReceipt.has("amount")) setCode(currency);
      if (fromReceipt.has("note")) setNote("");
      setFromReceipt(new Set());
      asked.current = undefined;
    }
    wanted.current = next[0];
    setFiles(next);
  };
  const autoRead = scan && options.readReceipt && category && !category.health ? files[0] : undefined;
  useEffect(() => {
    if (!autoRead || asked.current === autoRead) return;
    asked.current = autoRead;
    wanted.current = autoRead;
    read.mutate({ claim: null, file: autoRead, kind: categoryId });
  }, [autoRead, categoryId, read]);
  const room = Math.max(0, HR_RECEIPTS_PER_LINE - receipts.length);

  const submit = () => {
    const parsed = hrExpenseLineSchema.safeParse({ id, date, categoryId, amount, currency: code, units: unit && units.trim() ? units.trim() : null, note, reason: line?.reason ?? "", billable: hasProject && billable });
    if (!parsed.success) return setErrors(fieldErrors(parsed.error.issues));
    setErrors({});
    onSave(parsed.data, files);
  };

  const categoryField = (
    <HrField label="Category" required error={errors.categoryId}>
      {(p) => (
        <select {...p} className={HR_SELECT_CLASS} value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
          <option value="">Choose a category</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      )}
    </HrField>
  );
  const dateField = <HrField label="Date" required error={errors.date} help={readHelp("date")}>{(p) => <Input {...p} type="date" max={todayKey()} className="min-h-[44px]" value={date} onChange={(e) => { dateTyped.current = true; typed("date"); setDate(e.target.value); }} />}</HrField>;
  const moneyFields = (
    <div className="grid min-w-0 gap-2">
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_7rem] gap-3">
        <HrField label="Amount" required error={errors.amount} help={readHelp("amount")}>{(p) => <Input {...p} inputMode="decimal" autoComplete="off" className="min-h-[44px] tabular-nums" value={amount} onChange={(e) => { moneyTyped.current = true; typed("amount"); setAmount(e.target.value); }} />}</HrField>
        <HrField label="Currency" required error={errors.currency} help={currencyHelp()}>{(p) => <Input {...p} autoComplete="off" maxLength={3} className="min-h-[44px] uppercase" value={code} onChange={(e) => { moneyTyped.current = true; typed("currency"); setCode(e.target.value.toUpperCase()); }} />}</HrField>
      </div>
      {otherCurrency && (
        <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" onClick={() => setCode(otherCurrency)}>{`Use ${otherCurrency}`}</Button>
      )}
    </div>
  );
  const photoFields = (
    <>
      <CameraButton files={files} onChange={chooseFiles} max={room} />
      {room > 0 && <FileField files={files} onChange={chooseFiles} max={room} />}
    </>
  );

  return (
    <HrSheetForm title={sheetTitle(scan, line !== null)} onClose={onClose} onSubmit={submit} saving={saving} problem={problem} action={line ? "Save expense" : "Add expense"}>
      {scan ? (
        <>
          {categoryField}
          {photoFields}
          <ScanStatus readOn={options.readReceipt} category={category} file={files.length > 0} read={read} onAgain={() => read.mutate({ claim: null, file: files[0], kind: categoryId })} />
          {moneyFields}
          {dateField}
        </>
      ) : (
        <PhoneFirst then={<>{categoryField}{dateField}</>} first={moneyFields} />
      )}
      {unit && <HrField label={`Number of ${unit}${unit === "km" ? "" : "s"}`} error={errors.units}>{(p) => <Input {...p} inputMode="decimal" className="min-h-[44px]" value={units} onChange={(e) => setUnits(e.target.value)} />}</HrField>}
      <HrField label="Note" error={errors.note} help={readHelp("note")}>{(p) => <Input {...p} maxLength={300} className="min-h-[44px]" value={note} onChange={(e) => { typed("note"); setNote(e.target.value); }} />}</HrField>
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
      {!scan && photoFields}
      {offerRead && !claimId && <p className="text-sm text-muted-foreground">Save the claim as a draft first, and AI can read the receipt for you.</p>}
      {offerRead && claimId && (
        <div className="grid min-w-0 gap-2" aria-live="polite">
          <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={read.isPending} onClick={() => read.mutate({ claim: claimId, file: files[0], kind: categoryId })}>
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

/** What became of a scanned photo, said in one place that is read out when it changes. */
function ScanStatus({ readOn, category, file, read, onAgain }: Readonly<{ readOn: boolean; category: HrExpenseOptions["categories"][number] | undefined; file: boolean; read: { isPending: boolean; isError: boolean; error: unknown; data: HrReceiptFill | undefined }; onAgain: () => void }>) {
  const say = (text: string) => <p className="text-sm text-muted-foreground">{text}</p>;
  const body = () => {
    if (!readOn) return say(file ? "The receipt is attached. AI reading is switched off, so type the details yourself." : "AI reading is switched off. Add the photo, then type the details yourself.");
    if (!category) return say("Choose the category first. Receipts that can show health details are not read by AI.");
    if (category.health) return say(`${file ? "The receipt is attached. " : ""}Receipts of this category can show health details, so AI does not read them. Type the details yourself.`);
    if (!file) return say("Take a photo or choose the file, and AI reads the amount, date and shop.");
    if (read.isPending) return say("Reading the receipt...");
    if (read.isError) {
      return (
        <>
          <p role="alert" className="text-sm text-destructive">{`${serverMessage(read.error, "The receipt could not be read.")} It is attached: type the details yourself.`}</p>
          <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" onClick={onAgain}>Try reading again</Button>
        </>
      );
    }
    if (!read.data) return null;
    if (nothingRead(read.data)) return say("The receipt is attached. It could not be read, so type the details yourself.");
    return (
      <SupportAiCard title="Read from your receipt" tag="Check it" source="What the reader was not sure of was left empty. Nothing is sent until you send the claim.">
        <ReceiptFill value={read.data} />
      </SupportAiCard>
    );
  };
  return <div className="grid min-w-0 gap-2" role="status">{body()}</div>;
}
