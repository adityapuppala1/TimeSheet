/** The ghost-employee check: who joined and who is leaving this month, with the employee code and the day (D4). */
import type { HrPayrollMonthView, HrPayrollPersonLine } from "@timesheet/shared";
import { Link } from "react-router";
import { permissions } from "@timesheet/shared";
import { useAuthStore } from "../../store/auth";
import { inactiveWithoutLastDayLine, peopleCheckLine, personDayLine, personStatusLabel, withoutBankLine } from "../../lib/hr-payroll";
import { PersonAvatar } from "../attendance/attendance-ui";
import { Badge } from "../ui/badge";
import { SectionCard } from "../attendance/attendance-ui";
import { revealProps } from "./ui";

function Group({ heading, lines }: Readonly<{ heading: string; lines: HrPayrollPersonLine[] }>) {
  if (lines.length === 0) return null;
  return (
    <div className="grid min-w-0 gap-1.5">
      <h3 className="text-sm font-medium">{heading}</h3>
      <ul className="grid min-w-0 gap-1.5" aria-label={heading}>
        {lines.map((p, i) => (
          <li key={p.user.id} data-viewer={p.isViewer ? "true" : undefined} {...revealProps(i, `flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border p-2 text-sm ${p.isViewer ? "border-primary/40 bg-primary/5" : "border-border bg-card"}`)}>
            <PersonAvatar name={p.user.name} avatarUrl={p.user.avatarUrl} />
            <span className="min-w-0 break-words font-medium">{p.user.name}</span>
            {p.isViewer && <Badge variant="default">You</Badge>}
            {p.employeeCode && <span className="text-xs text-muted-foreground">{p.employeeCode}</span>}
            <Badge variant="outline">{personStatusLabel(p.status, p)}</Badge>
            <span className="text-xs text-muted-foreground">{personDayLine(p)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function HrPayrollPeopleCheck({ check }: Readonly<{ check: HrPayrollMonthView["peopleCheck"] }>) {
  const mayUsers = useAuthStore((s) => s.user?.permissions.includes(permissions.USERS_MANAGE) ?? false);
  const nobody = check.joined.length === 0 && check.leaving.length === 0;
  return (
    <SectionCard className="rounded-xl border-primary/25 bg-gradient-to-bl from-primary/10 via-card to-card" title="New joiners and leavers" description="Check these people before you lock. They are the ones a payroll mistake usually involves.">
      <div className="grid min-w-0 gap-3">
        {nobody ? <p className="text-sm text-muted-foreground">Nobody joined or left this month.</p> : <p className="text-sm">{peopleCheckLine(check.joined.length, check.leaving.length)}</p>}
        <Group heading="Joined this month" lines={check.joined} />
        <Group heading="Leaving this month" lines={check.leaving} />
        {check.inactiveWithoutLastDay > 0 && (
          <p className="text-xs text-muted-foreground">
            {inactiveWithoutLastDayLine(check.inactiveWithoutLastDay)}{" "}
            {mayUsers && (
              <Link to="/app/users" className="focus-ring rounded text-primary underline-offset-2 hover:underline">
                Open Users
              </Link>
            )}
          </p>
        )}
        {check.withoutBankDetails > 0 && <p className="text-xs text-muted-foreground">{withoutBankLine(check.withoutBankDetails)}</p>}
      </div>
    </SectionCard>
  );
}
