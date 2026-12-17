/** Changed since lock: rows grouped Added / Removed / Changed. The bank flag shows no value, only that it changed (D6). */
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import type { HrPayrollChange } from "@timesheet/shared";
import { HR_PAYROLL_CHANGES_HELP, changeText, payrollServerMessage } from "../../lib/hr-payroll";
import { runInBackground } from "../../lib/run-in-background";
import { hrPayrollApi, hrPayrollChangesKey } from "../../services/hr-api";
import { SectionCard } from "../attendance/attendance-ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";

const GROUPS: { kind: HrPayrollChange["kind"]; heading: string }[] = [
  { kind: "ADDED", heading: "Added" },
  { kind: "REMOVED", heading: "Removed" },
  { kind: "CHANGED", heading: "Changed" }
];

function Row({ c }: Readonly<{ c: HrPayrollChange }>) {
  return (
    <li className="grid min-w-0 gap-1 rounded-xl border border-border bg-card p-2.5 text-sm transition-colors hover:bg-primary/5">
      <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0 break-words font-medium">{c.user.name}</span>
        {c.employeeCode && <span className="text-xs text-muted-foreground">{c.employeeCode}</span>}
        {c.bankChangedAfterLock && (
          <Badge variant="warning">
            <AlertTriangle className="mr-1 h-3 w-3" aria-hidden="true" />
            Bank details changed after the lock
          </Badge>
        )}
      </p>
      {c.kind === "CHANGED" && c.columns.length > 0 && (
        <ul className="grid gap-0.5 text-xs text-muted-foreground">
          {c.columns.map((col) => (
            <li key={col.key} className="break-words">
              {changeText(col)}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

export function HrPayrollChanges({ month }: Readonly<{ month: string }>) {
  const q = useQuery({ queryKey: hrPayrollChangesKey(month), queryFn: () => hrPayrollApi.changes(month), retry: false });
  return (
    <SectionCard className="rounded-xl" title="Changed since the lock" description={HR_PAYROLL_CHANGES_HELP}>
      <div className="grid min-w-0 gap-3">
        {q.isLoading && <Skeleton className="h-16 w-full" aria-busy="true" aria-label="Loading changes since the lock" />}
        {q.isError && (
          <div role="alert" className="grid gap-2">
            <p className="text-sm text-destructive">{payrollServerMessage(q.error)}</p>
            <div>
              <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(q.refetch())}>
                Try again
              </Button>
            </div>
          </div>
        )}
        {q.data && q.data.changes.length === 0 && <p className="text-sm text-muted-foreground">No changes since the lock. These figures still match the live ones.</p>}
        {q.data &&
          GROUPS.map(({ kind, heading }) => {
            const rows = q.data.changes.filter((c) => c.kind === kind);
            if (rows.length === 0) return null;
            return (
              <div key={kind} className="grid min-w-0 gap-1.5">
                <h3 className="text-sm font-medium">{`${heading} (${rows.length})`}</h3>
                <ul className="grid min-w-0 gap-1.5" aria-label={heading}>
                  {rows.map((c) => (
                    <Row key={c.user.id} c={c} />
                  ))}
                </ul>
              </div>
            );
          })}
        {q.data?.truncated && <p className="text-xs text-muted-foreground">{`Showing the first ${q.data.changes.length} of ${q.data.total} people.`}</p>}
      </div>
    </SectionCard>
  );
}
