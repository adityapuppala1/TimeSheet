/** The pending-items panel of the payroll preview (extracted from PayrollExport; shared with People > Payroll). */
import { AlertTriangle } from "lucide-react";
import { Link } from "react-router";
import { formatDate } from "../../lib/format";
import { pendingBreakdown, pendingKindLabel, type PayrollReportDto, type PendingItem } from "../../lib/payroll";
import { Badge } from "../ui/badge";

export function PayrollPendingPanel({ pending, locked }: Readonly<{ pending: PayrollReportDto["pending"]; locked: boolean }>) {
  const shown = pending.items.slice(0, 8);
  return (
    <div role="status" className="grid gap-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
      <p className="flex items-start gap-1.5 font-medium">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning-ink" aria-hidden="true" />
        {pending.total} item(s) still waiting: {pendingBreakdown(pending)}.
      </p>
      <p className="text-xs text-muted-foreground">
        {locked ? "These were waiting when the month was locked." : "Decide them before locking, or the figures may still change. Locking with items pending needs a second confirmation."}
      </p>
      <ul className="grid gap-1 text-xs">
        {shown.map((item: PendingItem) => (
          <li key={`${item.kind}-${item.id}`} className="flex flex-wrap items-center gap-1.5">
            <Badge variant="warning">{pendingKindLabel(item.kind)}</Badge>
            <span className="min-w-0 truncate">
              {item.name || "Someone"}, {formatDate(item.date)}
            </span>
            <Link to={item.link} className="focus-ring inline-flex min-h-[44px] items-center rounded px-1 text-primary underline-offset-2 hover:underline">
              Open
            </Link>
          </li>
        ))}
      </ul>
      {pending.total > shown.length && <p className="text-xs text-muted-foreground">and {pending.total - shown.length} more. All of them are under Attendance, Team, in Approvals.</p>}
    </div>
  );
}
