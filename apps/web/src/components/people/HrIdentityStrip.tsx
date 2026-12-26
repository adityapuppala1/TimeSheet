/** Who this is at a glance: role, department and tenure chips, and the account type when it is not an employee's. Shared by the person page and My profile. Renders nothing when all are empty. */
import { accountTypeLabels, type AccountType } from "@timesheet/shared";
import { Briefcase, Building2, CalendarClock, Tag } from "lucide-react";
import { tenureLabel } from "../../lib/hr-profile";

export function HrIdentityStrip({
  designation,
  department,
  joinDate,
  accountType
}: Readonly<{ designation: string | null; department: string | null; joinDate: string | null; accountType?: AccountType }>) {
  const tenure = tenureLabel(joinDate, new Date());
  const tag = accountType && accountType !== "EMPLOYEE" ? `${accountTypeLabels[accountType]} account` : null;
  const items = [
    { Icon: Tag, label: "Account type", value: tag },
    { Icon: Briefcase, label: "Role", value: designation },
    { Icon: Building2, label: "Department", value: department },
    { Icon: CalendarClock, label: "With the company", value: tenure }
  ].filter((i) => i.value);
  if (items.length === 0) return null;
  return (
    <dl aria-label="Identity" className="flex min-w-0 flex-wrap gap-2">
      {items.map(({ Icon, label, value }) => (
        <div key={label} className="flex min-w-0 items-center gap-2 rounded-full border border-border bg-card px-3 py-1.5 text-sm shadow-xs">
          <Icon className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
          <dt className="sr-only">{label}</dt>
          <dd className="min-w-0 break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
