/**
 * WHAT: People > Payroll (the last 12 months) and one month's page. Reads stay available with payroll off (no
 * RequireHrms): write controls hide and a read-only banner shows. Routes live in App.tsx, before people/:userId.
 */
import { CalendarDays } from "lucide-react";
import { useParams } from "react-router";
import { HrPayrollMonthList } from "../components/people/HrPayrollMonthList";
import { HrPayrollMonthPage } from "../components/people/HrPayrollMonthPage";
import { HrPageHeader } from "../components/people/ui";
import { HR_PAYROLL_OFF_BANNER, HR_PAYROLL_PAGE_DESCRIPTION } from "../lib/hr-payroll";
import { useHrmsStatus } from "../lib/use-hrms";

export function PeoplePayrollPage() {
  const status = useHrmsStatus();
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="Payroll" icon={CalendarDays} description={HR_PAYROLL_PAGE_DESCRIPTION} />
      {status && status.enabled.payroll !== true && <p className="rounded-xl border border-border bg-muted/30 p-3 text-sm text-muted-foreground">{HR_PAYROLL_OFF_BANNER}</p>}
      <HrPayrollMonthList />
    </div>
  );
}

export function PeoplePayrollMonthPage() {
  const { month = "" } = useParams();
  return <HrPayrollMonthPage month={month} />;
}
