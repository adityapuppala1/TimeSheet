/**
 * People > Payroll: the last 12 months. Cards below md, a table from md (the HrExitList pattern). Every state carries
 * text, never colour alone. "Waiting for you" marks a lock request that needs the caller as the checker.
 */
import { useQuery } from "@tanstack/react-query";
import { CalendarDays } from "lucide-react";
import { Link } from "react-router";
import type { HrPayrollMonthSummary } from "@timesheet/shared";
import { HR_PAYROLL_ATTENDANCE_OFF_ADMIN_ONLY, HR_PAYROLL_ATTENDANCE_OFF_BODY, HR_PAYROLL_ATTENDANCE_OFF_TITLE, HR_PAYROLL_EMPTY_DESCRIPTION, HR_PAYROLL_EMPTY_TITLE, isAttendanceOffError, checklistLine, lockedLine, monthStateText, monthStateTone, monthTitle, payrollMonthPath, payrollServerMessage, peopleChangeLine, peopleCountLine } from "../../lib/hr-payroll";
import { runInBackground } from "../../lib/run-in-background";
import { useAuthStore } from "../../store/auth";
import { canOpenWorkspaceSettings } from "../../utils/settings-tabs";
import { hrPayrollApi, hrPayrollMonthsKey } from "../../services/hr-api";
import { Badge } from "../ui/badge";
import { usePhoneFrame } from "../../lib/phone-look";
import { PhoneMonths } from "../phone/money/ListPages";
import { Button } from "../ui/button";
import { HrEmptyState, HrSpotlightCard, revealProps } from "./ui";
import { Skeleton } from "../ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";

export function PayrollLoadError({ error, onRetry }: Readonly<{ error: unknown; onRetry: () => void }>) {
  const maySet = useAuthStore((st) => canOpenWorkspaceSettings(st.user));
  if (isAttendanceOffError(error)) {
    return (
      <div role="status" className="grid min-w-0 gap-2 rounded-xl border border-warning/40 bg-warning/10 p-4">
        <p className="text-sm font-semibold">{HR_PAYROLL_ATTENDANCE_OFF_TITLE}</p>
        <p className="text-sm text-muted-foreground">{HR_PAYROLL_ATTENDANCE_OFF_BODY}</p>
        {maySet ? (
          <div>
            <Button asChild className="min-h-[44px]">
              <Link to="/app/settings?tab=attendance">Turn on Attendance & Leave</Link>
            </Button>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{HR_PAYROLL_ATTENDANCE_OFF_ADMIN_ONLY}</p>
        )}
      </div>
    );
  }
  return (
    <div role="alert" className="grid min-w-0 gap-3 rounded-xl border border-destructive/40 p-4">
      <p className="text-sm text-destructive">{payrollServerMessage(error)}</p>
      <div>
        <Button variant="outline" className="min-h-[44px]" onClick={onRetry}>
          Try again
        </Button>
      </div>
    </div>
  );
}

function Badges({ m }: Readonly<{ m: HrPayrollMonthSummary }>) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      <Badge variant={monthStateTone(m.state)}>{monthStateText(m)}</Badge>
      {m.waitingForCaller && <Badge variant="warning">Waiting for you</Badge>}
    </div>
  );
}

function detailLine(m: HrPayrollMonthSummary): string {
  return [lockedLine(m), peopleChangeLine(m), m.checklist ? checklistLine(m.checklist) : ""].filter((x) => x !== "").join(" · ");
}

function MonthCard({ m, index }: Readonly<{ m: HrPayrollMonthSummary; index: number }>) {
  return (
    <li {...revealProps(index, "grid min-w-0")}>
      <HrSpotlightCard className="grid min-w-0 gap-1.5 rounded-xl p-3 shadow-xs">
      <Link to={payrollMonthPath(m.month)} className="focus-ring flex min-h-[44px] min-w-0 items-center break-words rounded text-sm font-medium hover:underline">
        {monthTitle(m.month)}
      </Link>
      <p className="text-xs text-muted-foreground">{peopleCountLine(m.people)}</p>
      {detailLine(m) !== "" && <p className="break-words text-xs text-muted-foreground">{detailLine(m)}</p>}
      <Badges m={m} />
      </HrSpotlightCard>
    </li>
  );
}

function MonthTable({ rows }: Readonly<{ rows: HrPayrollMonthSummary[] }>) {
  return (
    <Table>
      <caption className="sr-only">Payroll months</caption>
      <TableHeader>
        <TableRow>
          <TableHead scope="col">Month</TableHead>
          <TableHead scope="col">Status</TableHead>
          <TableHead scope="col">People</TableHead>
          <TableHead scope="col">Locked</TableHead>
          <TableHead scope="col">Checklist</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((m, i) => (
          <TableRow key={m.month} {...revealProps(i, "transition-colors hover:bg-primary/5 focus-within:bg-primary/5")}>
            <TableCell className="min-w-0">
              <Link to={payrollMonthPath(m.month)} className="focus-ring min-w-0 break-words rounded font-medium hover:underline">
                {monthTitle(m.month)}
              </Link>
            </TableCell>
            <TableCell>
              <Badges m={m} />
            </TableCell>
            <TableCell className="text-sm text-muted-foreground">
              {peopleCountLine(m.people)}
              {peopleChangeLine(m) !== "" && <span className="block text-xs">{peopleChangeLine(m)}</span>}
            </TableCell>
            <TableCell className="text-sm text-muted-foreground">{lockedLine(m) || "Not locked"}</TableCell>
            <TableCell className="text-sm text-muted-foreground">{checklistLine(m.checklist)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function HrPayrollMonthList() {
  const q = useQuery({ queryKey: hrPayrollMonthsKey, queryFn: hrPayrollApi.months, retry: false });
  const rows = q.data ?? [];
  const phone = usePhoneFrame();
  return (
    <div className="grid min-w-0 gap-3">
      {q.isLoading && (
        <div className="grid gap-2" aria-busy="true" aria-label="Loading payroll months">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      )}
      {q.isError && <PayrollLoadError error={q.error} onRetry={() => runInBackground(q.refetch())} />}
      {q.data && rows.length === 0 && <HrEmptyState icon={CalendarDays} title={HR_PAYROLL_EMPTY_TITLE} description={HR_PAYROLL_EMPTY_DESCRIPTION} />}
      {phone && rows.length > 0 && <PhoneMonths rows={rows} />}
      {!phone && rows.length > 0 && (
        <>
          <ul className="grid min-w-0 gap-2 md:hidden" aria-label="Payroll months">
            {rows.map((m, i) => (
              <MonthCard key={m.month} m={m} index={i} />
            ))}
          </ul>
          <div className="hidden min-w-0 overflow-x-auto rounded-xl border border-border bg-card shadow-xs md:block">
            <MonthTable rows={rows} />
          </div>
        </>
      )}
    </div>
  );
}
