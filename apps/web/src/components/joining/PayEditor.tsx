/** The yearly pay of a letter: currency and its parts. */
import { Plus, Trash2 } from "lucide-react";
import { formatHrPay, hrPayCurrencies, hrPayTotal, type HrOfferPay, type HrPayCurrency } from "@timesheet/shared";
import { HR_SELECT_CLASS } from "../people/hr-org-ui";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

export function PayEditor({ pay, onChange, error }: Readonly<{ pay: HrOfferPay; onChange: (next: HrOfferPay) => void; error?: string }>) {
  const edit = (at: number, patch: Partial<HrOfferPay["lines"][number]>) => onChange({ ...pay, lines: pay.lines.map((l, i) => (i === at ? { ...l, ...patch } : l)) });
  return (
    <fieldset className="grid min-w-0 gap-2">
      <legend className="pb-1 text-sm font-semibold">Pay for the year</legend>
      <select className={HR_SELECT_CLASS} aria-label="Currency" value={pay.currency} onChange={(e) => onChange({ ...pay, currency: e.target.value as HrPayCurrency })}>
        {hrPayCurrencies.map((c) => <option key={c} value={c}>{c}</option>)}
      </select>
      {pay.lines.map((line, at) => (
        <div key={at} className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,1fr)_10rem_auto_auto] sm:items-center">
          <Input className="min-h-[44px]" aria-label={`Part ${at + 1} name`} maxLength={60} value={line.label} onChange={(e) => edit(at, { label: e.target.value })} />
          <Input type="number" inputMode="numeric" min={0} step={1} className="min-h-[44px]" aria-label={`Part ${at + 1} amount`} value={Number.isNaN(line.amount) ? "" : line.amount} onChange={(e) => edit(at, { amount: e.target.value === "" ? Number.NaN : Number(e.target.value) })} />
          <div className="flex min-h-[44px] items-center gap-2">
            <Checkbox id={`basic-${at}`} checked={line.basic} onCheckedChange={(v) => edit(at, { basic: v === true })} />
            <Label htmlFor={`basic-${at}`}>Basic</Label>
          </div>
          <Button type="button" variant="ghost" size="icon" className="h-11 w-11" aria-label={`Remove part ${at + 1}`} onClick={() => onChange({ ...pay, lines: pay.lines.filter((_, i) => i !== at) })}>
            <Trash2 className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      ))}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <Button type="button" variant="outline" className="min-h-[44px]" disabled={pay.lines.length >= 20} onClick={() => onChange({ ...pay, lines: [...pay.lines, { label: "", amount: Number.NaN, basic: false }] })}>
          <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Add a part
        </Button>
        <span className="text-sm font-semibold">{`Total ${formatHrPay(hrPayTotal({ lines: pay.lines.filter((l) => !Number.isNaN(l.amount)) }), pay.currency)}`}</span>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </fieldset>
  );
}
