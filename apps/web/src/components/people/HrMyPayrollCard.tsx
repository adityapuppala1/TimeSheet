/**
 * "My payroll days" on My HR profile (plan 7 D13): the signed-in person's own figures from LOCKED months, newest first.
 * Never live figures, never another person's row, never bank or PAN. Hidden when the server says `enabled: false`
 * (payroll off) and while there is nothing to say about a failed read other than "try again". Each row opens a sheet.
 */
import { useQuery } from "@tanstack/react-query";
import { CalendarDays, ChevronRight } from "lucide-react";
import { useState } from "react";
import { HR_PAYROLL_PERSON_STATUS_LABELS, type HrMyPayrollMonth } from "@timesheet/shared";
import { HR_MY_PAYROLL_DEFINITIONS, HR_MY_PAYROLL_DESCRIPTION, HR_MY_PAYROLL_EMPTY, HR_MY_PAYROLL_TITLE, monthTitle, myPayrollRowLine, payrollServerMessage } from "../../lib/hr-payroll";
import { hrExpiryDay } from "../../lib/hr-documents";
import { runInBackground } from "../../lib/run-in-background";
import { hrMyPayrollApi, hrMyPayrollKey } from "../../services/hr-api";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Skeleton } from "../ui/skeleton";
import { revealProps } from "./ui";

const SHEET = "min-w-0 max-md:left-0 max-md:top-0 max-md:h-dvh max-md:max-h-none max-md:w-full max-md:max-w-none max-md:translate-x-0 max-md:translate-y-0 max-md:rounded-none sm:max-w-lg";

function Fact({ label, children }: Readonly<{ label: string; children: React.ReactNode }>) {
  return (
    <div className="grid min-w-0 gap-0.5 rounded-xl border border-border bg-muted/30 p-2.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-sm font-medium">{children}</dd>
    </div>
  );
}

const orNone = (n: number | null): string => (n === null ? "Not recorded" : String(n));

function DetailSheet({ month, onClose }: Readonly<{ month: HrMyPayrollMonth | null; onClose: () => void }>) {
  return (
    <Dialog open={month !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={SHEET}>
        {month && (
          <>
            <DialogHeader>
              <DialogTitle>{monthTitle(month.month)}</DialogTitle>
              <DialogDescription>{`Locked ${hrExpiryDay(month.lockedAt)} · version ${month.version}`}</DialogDescription>
            </DialogHeader>
            <div className="grid min-w-0 gap-3 overflow-y-auto">
              <dl className="grid min-w-0 grid-cols-2 gap-2">
                <Fact label="Status">{HR_PAYROLL_PERSON_STATUS_LABELS[month.status]}</Fact>
                <Fact label="Calendar days">{month.calendarDays}</Fact>
                <Fact label="Working days">{month.workingDays}</Fact>
                <Fact label="Paid days">{month.paidDays}</Fact>
                <Fact label="Loss of pay days">{month.lopDays}</Fact>
                <Fact label="Half days">{month.halfDays}</Fact>
                <Fact label="Work from home days">{month.wfhDays}</Fact>
                <Fact label="Late marks">{orNone(month.lateMarks)}</Fact>
                <Fact label="Overtime hours">{orNone(month.overtimeHours)}</Fact>
              </dl>
              <section aria-label="Leave taken" className="grid gap-1.5">
                <h3 className="text-sm font-semibold">Leave taken</h3>
                {month.leave.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No leave this month.</p>
                ) : (
                  <dl className="grid min-w-0 gap-1.5">
                    {month.leave.map((l) => (
                      <div key={l.code} className="flex min-w-0 items-baseline justify-between gap-3 text-sm">
                        <dt className="min-w-0 break-words">{l.name}</dt>
                        <dd className="shrink-0 font-medium">{l.days}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </section>
              <p className="text-xs text-muted-foreground">{HR_MY_PAYROLL_DEFINITIONS}</p>
            </div>
            <DialogFooter>
              <Button variant="outline" className="min-h-[44px]" onClick={onClose}>
                Close
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function HrMyPayrollCard() {
  const query = useQuery({ queryKey: hrMyPayrollKey, queryFn: hrMyPayrollApi.mine, retry: false });
  const [open, setOpen] = useState<HrMyPayrollMonth | null>(null);
  const view = query.data;
  if (view && !view.enabled) return null;

  return (
    <Card className="rounded-xl shadow-xs">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <span aria-hidden="true" className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><CalendarDays className="h-4 w-4" /></span>
          {HR_MY_PAYROLL_TITLE}
        </CardTitle>
        <CardDescription>{HR_MY_PAYROLL_DESCRIPTION}</CardDescription>
      </CardHeader>
      <CardContent className="grid min-w-0 gap-2">
        {query.isLoading && (
          <div className="grid gap-2" aria-busy="true" aria-label="Loading your payroll days">
            <Skeleton className="h-11 w-full" />
            <Skeleton className="h-11 w-full" />
          </div>
        )}
        {query.isError && (
          <div role="alert" className="grid min-w-0 gap-3">
            <p className="text-sm text-destructive">{payrollServerMessage(query.error)}</p>
            <div>
              <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(query.refetch())}>
                Try again
              </Button>
            </div>
          </div>
        )}
        {view && view.months.length === 0 && <p className="text-sm text-muted-foreground">{HR_MY_PAYROLL_EMPTY}</p>}
        {view && view.months.length > 0 && (
          <ul className="grid min-w-0 gap-2" aria-label="Locked months">
            {view.months.map((m, i) => (
              <li key={`${m.month}-${m.version}`} {...revealProps(i, "min-w-0")}>
                <button
                  type="button"
                  className="focus-ring flex min-h-[44px] w-full min-w-0 items-center justify-between gap-3 rounded-xl border border-border bg-card px-3 py-2 text-left text-sm transition-colors hover:border-primary/35 hover:bg-primary/5"
                  aria-label={`${myPayrollRowLine(m)}. Show details`}
                  onClick={() => setOpen(m)}
                >
                  <span className="min-w-0 break-words">{myPayrollRowLine(m)}</span>
                  <span className="flex shrink-0 items-center gap-2">
                    <Badge variant="muted">{`Version ${m.version}`}</Badge>
                    <ChevronRight className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      <DetailSheet month={open} onClose={() => setOpen(null)} />
    </Card>
  );
}
