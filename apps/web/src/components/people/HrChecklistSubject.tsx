/**
 * Who or what a checklist run is about. A person (or pre-joiner) shows their avatar and links to their page. A payroll
 * run's subject is a month (plan 7 D12): "November 2026 payroll", a calendar icon, and a link to the month page only for
 * someone who can open it. A month is never linked as a person.
 */
import { CalendarDays } from "lucide-react";
import { Link } from "react-router";
import { permissions, type HrChecklistSubjectRef } from "@timesheet/shared";
import { checklistRunMonth, payrollMonthPath } from "../../lib/hr-payroll";
import { subjectPath } from "../../lib/hr-pre-joiners";
import { useAuthStore } from "../../store/auth";
import { PersonAvatar } from "../attendance/attendance-ui";

const NO_PERMISSIONS: string[] = [];
const LINK = "focus-ring flex min-h-[44px] min-w-0 items-center break-words rounded hover:underline";

export function HrChecklistSubject({ subject, className, linkClassName }: Readonly<{ subject: HrChecklistSubjectRef; className?: string; linkClassName: string }>) {
  const held = useAuthStore((s) => s.user?.permissions) ?? NO_PERMISSIONS;
  const month = checklistRunMonth(subject);
  const monthLink = month !== null && held.includes(permissions.HR_PAYROLL);
  return (
    <>
      {month === null ? (
        <PersonAvatar name={subject.name} avatarUrl={subject.avatarUrl} className={className} />
      ) : (
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <CalendarDays className="h-4 w-4" aria-hidden="true" />
        </span>
      )}
      {month === null && (
        <Link to={subjectPath(subject)} className={`${LINK} ${linkClassName}`}>
          {subject.name}
        </Link>
      )}
      {month !== null && monthLink && (
        <Link to={payrollMonthPath(month)} className={`${LINK} ${linkClassName}`}>
          {subject.name}
        </Link>
      )}
      {month !== null && !monthLink && <span className={`min-w-0 break-words ${linkClassName}`}>{subject.name}</span>}
    </>
  );
}
