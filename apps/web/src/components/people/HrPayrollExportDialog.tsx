/** Export a month for the payroll provider. Downloads are fetch + blob with the server's file name. A 429 shows the too-many text. */
import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { HR_PAYROLL_DEFAULT_PROFILE, HR_PAYROLL_PROFILE_LABELS, hrPayrollProfiles, isHrPayrollProfile, permissions, type HrPayrollMonthView, type HrPayrollProfile } from "@timesheet/shared";
import { HR_PAYROLL_BANK_OPEN_HINT, HR_PAYROLL_BANK_WARNING, HR_PAYROLL_PROFILE_HELP, canCorrect, monthTitle, payrollServerMessage } from "../../lib/hr-payroll";
import { HR_SETTINGS_KEY, hrApi, hrPayrollApi } from "../../services/hr-api";
import { useAuthStore } from "../../store/auth";
import { usePayModule } from "../../lib/use-hr-pay";
import { IncludePay } from "../pay/IncludePay";
import { IncludeBenefits, useCanIncludeBenefits } from "../benefits/IncludeBenefits";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Label } from "../ui/label";
import { toast } from "../ui/toaster";

const SHEET = "min-w-0 max-md:left-0 max-md:top-0 max-md:h-dvh max-md:max-h-none max-md:w-full max-md:max-w-none max-md:translate-x-0 max-md:translate-y-0 max-md:rounded-none sm:max-w-lg";
const selectClass = "focus-ring min-h-[44px] w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm";
const NO_PERMISSIONS: string[] = [];

export function HrPayrollExportDialog({ open, view, bankChangedCount, onClose }: Readonly<{ open: boolean; view: HrPayrollMonthView; bankChangedCount: number; onClose: () => void }>) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={SHEET}>{open && <Form view={view} bankChangedCount={bankChangedCount} onClose={onClose} />}</DialogContent>
    </Dialog>
  );
}

function Form({ view, bankChangedCount, onClose }: Readonly<{ view: HrPayrollMonthView; bankChangedCount: number; onClose: () => void }>) {
  const id = useId();
  const held = useAuthStore((s) => s.user?.permissions) ?? NO_PERMISSIONS;
  const settings = useQuery({ queryKey: HR_SETTINGS_KEY, queryFn: hrApi.settings, enabled: held.includes(permissions.HR_CONFIG), retry: false });
  const [picked, setPicked] = useState<HrPayrollProfile | null>(null);
  const [bank, setBank] = useState(false);
  const [corrections, setCorrections] = useState(false);
  const [pay, setPay] = useState(false);
  const payInPlan = usePayModule().entitled;
  const [benefits, setBenefits] = useState(false);
  const canBenefits = useCanIncludeBenefits();
  const fallback = settings.data?.payrollExportProfile;
  const profile = picked ?? (fallback && isHrPayrollProfile(fallback) ? fallback : HR_PAYROLL_DEFAULT_PROFILE);
  const version = view.version;
  const run = useMutation({
    mutationFn: async (kind: "export" | "fnf" | "register") => {
      if (kind === "fnf") return hrPayrollApi.downloadFnf(view.month);
      if (kind === "register") return hrPayrollApi.downloadRegister(view.month);
      const changesOnly = corrections && canCorrect(version);
      return hrPayrollApi.downloadExport(view.month, { profile, bank: bank && view.can.exportBank, corrections: changesOnly, version, ...(pay && payInPlan && !changesOnly ? { pay: true } : {}), ...(benefits && canBenefits && !changesOnly ? { benefits: true } : {}) });
    },
    onSuccess: () => toast.success("Download started", { description: monthTitle(view.month) }),
    onError: (err) => toast.error("Could not download the file", { description: payrollServerMessage(err) })
  });
  return (
    <>
      <DialogHeader>
        <DialogTitle>{`Export ${monthTitle(view.month)}`}</DialogTitle>
        <DialogDescription>{version ? `Version ${version}, exactly as locked.` : "These are live figures. They can still change until the month is locked."}</DialogDescription>
      </DialogHeader>
      <div className="grid min-w-0 gap-4">
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${id}-profile`}>Format</Label>
          <select id={`${id}-profile`} className={selectClass} value={profile} aria-describedby={`${id}-profile-help`} onChange={(e) => setPicked(e.target.value as HrPayrollProfile)}>
            {hrPayrollProfiles.map((p) => (
              <option key={p} value={p}>
                {HR_PAYROLL_PROFILE_LABELS[p]}
              </option>
            ))}
          </select>
          <p id={`${id}-profile-help`} className="text-xs text-muted-foreground">
            {HR_PAYROLL_PROFILE_HELP}
          </p>
        </div>
        {view.can.exportBank && (
          <div className="grid min-w-0 gap-1.5">
            <div className="flex min-w-0 items-start gap-2">
              <Checkbox id={`${id}-bank`} checked={bank} aria-describedby={`${id}-bank-help`} className="mt-1" onCheckedChange={(v) => setBank(v === true)} />
              <Label htmlFor={`${id}-bank`} className="min-w-0 break-words font-normal">
                Include bank and PAN
              </Label>
            </div>
            <p id={`${id}-bank-help`} className="text-xs text-muted-foreground">
              {HR_PAYROLL_BANK_WARNING}
            </p>
            <p className="text-xs text-muted-foreground">{HR_PAYROLL_BANK_OPEN_HINT}</p>
            {bankChangedCount > 0 && (
              <p role="status" className="rounded-xl border border-warning/40 bg-warning/10 p-2 text-xs">
                {`Bank details changed after the lock for ${bankChangedCount} ${bankChangedCount === 1 ? "person" : "people"}.`}
              </p>
            )}
          </div>
        )}
        {canCorrect(version) && (
          <div className="flex min-w-0 items-start gap-2">
            <Checkbox id={`${id}-corr`} checked={corrections} className="mt-1" onCheckedChange={(v) => setCorrections(v === true)} />
            <Label htmlFor={`${id}-corr`} className="min-w-0 break-words font-normal">{`Corrections only (changes since version ${(version ?? 2) - 1})`}</Label>
          </div>
        )}
        {payInPlan && <IncludePay month={view.month} checked={pay} corrections={corrections && canCorrect(version)} onChange={setPay} />}
        {canBenefits && <IncludeBenefits checked={benefits} corrections={corrections && canCorrect(version)} onChange={setBenefits} />}
        <div className="grid min-w-0 gap-2 border-t border-border pt-3">
          <p className="text-xs text-muted-foreground">Other files</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" className="min-h-[44px]" disabled={run.isPending} onClick={() => run.mutate("register")}>
              Attendance register
            </Button>
            <Button type="button" variant="outline" className="min-h-[44px]" disabled={run.isPending} onClick={() => run.mutate("fnf")}>
              Full and final inputs
            </Button>
          </div>
        </div>
      </div>
      <DialogFooter className="gap-2">
        <Button type="button" variant="outline" className="min-h-[44px]" onClick={onClose}>
          Close
        </Button>
        <Button type="button" className="min-h-[44px]" disabled={run.isPending} onClick={() => run.mutate("export")}>
          {run.isPending ? "Preparing..." : "Download"}
        </Button>
      </DialogFooter>
    </>
  );
}
