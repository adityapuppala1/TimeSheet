/** "Include pay" in the payroll export. Whether it may be ticked, and the counts, come from the server. No amounts. */
import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { HR_PAY_KEY, PAY_QUERY, hrPayApi } from "../../services/hr-pay-api";
import { Checkbox } from "../ui/checkbox";
import { Label } from "../ui/label";

export function IncludePay({ month, checked, corrections, onChange }: Readonly<{ month: string; checked: boolean; corrections: boolean; onChange: (on: boolean) => void }>) {
  const id = useId();
  const check = useQuery({ queryKey: [...HR_PAY_KEY, "export-check", month], queryFn: () => hrPayApi.exportCheck(month), ...PAY_QUERY }).data;
  if (!check) return null;
  const blocked = !check.allowed || corrections;
  return (
    <div className="grid min-w-0 gap-1.5">
      <div className="flex min-h-[44px] min-w-0 items-center gap-2">
        <Checkbox id={id} checked={checked && !blocked} disabled={blocked} aria-describedby={`${id}-help`} onCheckedChange={(v) => onChange(v === true)} />
        <Label htmlFor={id} className="min-w-0 break-words font-normal">Include pay</Label>
      </div>
      <p id={`${id}-help`} className="text-xs text-muted-foreground">
        {!check.allowed && check.why}
        {check.allowed && corrections && "Pay cannot go into a file of corrections."}
        {!blocked && `${check.withPay} with a pay record, ${check.withoutPay} without. Each export is recorded.`}
      </p>
      {!blocked && check.changedAfterLock > 0 && (
        <p role="status" className="rounded-xl border border-warning/40 bg-warning/10 p-2 text-xs">
          {`${check.changedAfterLock} pay ${check.changedAfterLock === 1 ? "record" : "records"} approved after the lock changed a figure of this month.`}
        </p>
      )}
    </div>
  );
}
