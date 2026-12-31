/** One line beside this year's balances, when leave is booked in the next leave year. */
import type { LeaveBalance } from "../../services/leave-api";
import { cn } from "../../lib/utils";
import { balanceBar } from "../phone/time/model";
import { useNextLeaveYear } from "./use-leave";

/**
 * Before that year's days are added there is no "left of": "-5 of 0" reads as a fault. Then it says what is booked, and what the
 * year will still hold (the server's year-end figure), which is what the request form counts from.
 */
export function nextYearPart(b: LeaveBalance): string {
  const bar = balanceBar(b);
  if (bar.total > 0) return `${b.leaveType.name} ${bar.left} of ${bar.total} days left`;
  const booked = b.used + b.pending;
  const later = b.projectedYearEnd > 0 ? `${b.projectedYearEnd} to spare by the end of that year` : "none added for that year yet";
  return `${b.leaveType.name} ${booked} ${booked === 1 ? "day" : "days"} booked, ${later}`;
}

export function NextYearLeave({ className }: Readonly<{ className?: string }>) {
  const next = useNextLeaveYear();
  if (!next) return null;
  const parts = next.rows.map(nextYearPart);
  return (
    <p className={cn("text-sm text-muted-foreground", className)} data-testid="leave-next-year">
      {`Leave year ${next.year}: ${parts.join(", ")}.`}
    </p>
  );
}
