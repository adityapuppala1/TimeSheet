/** "Include benefits" in the payroll export: only with the module on and for somebody who runs benefits. */
import { useId } from "react";
import { permissions } from "@timesheet/shared";
import { useHrmsStatus } from "../../lib/use-hrms";
import { useAuthStore } from "../../store/auth";
import { Checkbox } from "../ui/checkbox";
import { Label } from "../ui/label";

export function useCanIncludeBenefits(): boolean {
  const on = useHrmsStatus()?.enabled.benefits === true;
  const runs = useAuthStore((s) => s.user?.permissions.includes(permissions.HR_BENEFITS) === true);
  return on && runs;
}
export function IncludeBenefits({ checked, corrections, onChange }: Readonly<{ checked: boolean; corrections: boolean; onChange: (on: boolean) => void }>) {
  const id = useId();
  return (
    <div className="grid min-w-0 gap-1.5">
      <div className="flex min-h-[44px] min-w-0 items-center gap-2">
        <Checkbox id={id} checked={checked && !corrections} disabled={corrections} aria-describedby={`${id}-help`} onCheckedChange={(v) => onChange(v === true)} />
        <Label htmlFor={id} className="min-w-0 break-words font-normal">Include benefits</Label>
      </div>
      <p id={`${id}-help`} className="text-xs text-muted-foreground">{corrections ? "Benefits cannot go into a file of corrections." : "Adds four columns: currency, what the employee pays, what the company pays and allowances. Each export is recorded."}</p>
    </div>
  );
}
