/** The pending-items panel of the payroll preview (extracted from PayrollExport; shared with People > Payroll). */
import { AlertTriangle } from "lucide-react";
import { Link } from "react-router";
import { formatDate } from "../../lib/format";
import { usePhoneFrame } from "../../lib/phone-look";
import { PhoneList, PhoneItem, PhoneSection, Pill } from "../phone/kit";
import { pendingBreakdown, pendingKindLabel, type PayrollReportDto, type PendingItem } from "../../lib/payroll";
import { Badge } from "../ui/badge";

export function PayrollPendingPanel({ pending, locked }: Readonly<{ pending: PayrollReportDto["pending"]; locked: boolean }>) {
  const shown = pending.items.slice(0, 8);
  const phone = usePhoneFrame();
  const words = `${pending.total} item(s) still waiting: ${pendingBreakdown(pending)}.`;
  const rule = locked ? "These were waiting when the month was locked." : "Decide them before locking, or the figures may still change. Locking with items pending needs a second confirmation.";
  const more = pending.total > shown.length ? `and ${pending.total - shown.length} more. All of them are under Attendance, Team, in Approvals.` : null;
  if (phone) {
    return (
      <PhoneSection title={`${locked ? "Waiting when locked" : "Decide first"}, ${pending.total}`}>
        <div role="status" className="grid gap-1 text-sm">
          <p className="font-semibold">{words}</p>
          <p className="text-muted-foreground">{rule}</p>
        </div>
        <PhoneList>
          {shown.map((item: PendingItem) => (
            <PhoneItem key={`${item.kind}-${item.id}`} to={item.link} title={item.name || "Someone"} text={<>{formatDate(item.date)}<span className="mt-1 block"><Pill tone="warn">{pendingKindLabel(item.kind)}</Pill></span></>} />
          ))}
        </PhoneList>
        {more && <p className="text-sm text-muted-foreground">{more}</p>}
      </PhoneSection>
    );
  }
  return (
    <div role="status" className="grid gap-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
      <p className="flex items-start gap-1.5 font-medium">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning-ink" aria-hidden="true" />
        {words}
      </p>
      <p className="text-xs text-muted-foreground">
        {rule}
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
      {more && <p className="text-xs text-muted-foreground">{more}</p>}
    </div>
  );
}
