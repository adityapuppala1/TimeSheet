/**
 * The payroll panel of Attendance > Organisation. With HR payroll switched on (plan 7 D2) payroll is run by HR in
 * People > Payroll: without hr:payroll this is one line and no controls; with it, the same preview and downloads plus a
 * pointer (lock and re-open live in People > Payroll). With it switched off the panel is exactly what it always was.
 */
import { permissions } from "@timesheet/shared";
import { HR_PAYROLL_POINTER } from "../../lib/hr-payroll";
import { useHrmsStatus } from "../../lib/use-hrms";
import { useAuthStore } from "../../store/auth";
import { SectionCard } from "./attendance-ui";
import { PayrollExportCard } from "./PayrollExport";

export function PayrollOrgPanel() {
  const status = useHrmsStatus();
  const mayHr = useAuthStore((s) => s.user?.permissions.includes(permissions.HR_PAYROLL) ?? false);
  const payrollOn = status?.enabled.payroll === true;
  if (!payrollOn) return <PayrollExportCard />;
  if (mayHr) return <PayrollExportCard hrPayroll />;
  return (
    <SectionCard title="Payroll export">
      <p className="text-sm text-muted-foreground">{HR_PAYROLL_POINTER}</p>
    </SectionCard>
  );
}
