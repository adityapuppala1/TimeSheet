/**
 * The account tag on screen (User.accountType): a badge for the accounts that are not employees (an employee needs none), and the
 * form field of User management. Only a super admin changes the tag; System belongs to the app and is shown, never offered.
 */
import { useQuery } from "@tanstack/react-query";
import { accountTypeLabels, type AccountType, type AccountTypeImpact } from "@timesheet/shared";
import { Bot, UserRoundX, type LucideIcon } from "lucide-react";
import { userApi } from "../../services/api";
import { FormField, ReadOnlyField } from "../PersonFormDialog";
import { ProfileCardBadge } from "../ProfileCard";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Input } from "../ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { monthLabel } from "../../lib/payroll";

type Tagged = Exclude<AccountType, "EMPLOYEE">;
const TAG: Record<Tagged, { Icon: LucideIcon; title: string }> = {
  EXTERNAL: { Icon: UserRoundX, title: "Not an employee: left out of attendance, leave, payroll, HR and reports" },
  SYSTEM: { Icon: Bot, title: "An account the app uses: left out of attendance, leave, payroll, HR and reports" }
};

/** "External" or "System", as words with an icon. Nothing for an employee. */
export function AccountTypeBadge({ type, card = false }: Readonly<{ type: AccountType | null | undefined; card?: boolean }>) {
  if (!type || type === "EMPLOYEE") return null;
  const { Icon, title } = TAG[type];
  if (card) return <ProfileCardBadge icon={<Icon className="h-3.5 w-3.5" aria-hidden="true" />}>{accountTypeLabels[type]}</ProfileCardBadge>;
  return (
    <Badge variant="outline" className="shrink-0 gap-1" title={title}>
      <Icon className="h-3 w-3" aria-hidden="true" />
      {accountTypeLabels[type]}
    </Badge>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What is open for the person, as short phrases. An empty list: nothing is waiting. */
export function impactLines(impact: AccountTypeImpact): string[] {
  const lines: string[] = [];
  if (impact.openLeave > 0) lines.push(plural(impact.openLeave, "open leave request", "open leave requests"));
  if (impact.rosterDays > 0) lines.push(plural(impact.rosterDays, "roster day from today", "roster days from today"));
  if (impact.openChecklists > 0) lines.push(plural(impact.openChecklists, "open checklist", "open checklists"));
  if (impact.openExits > 0) lines.push(plural(impact.openExits, "open exit", "open exits"));
  if (impact.corrections > 0) lines.push(plural(impact.corrections, "attendance correction waiting (it can only be rejected)", "attendance corrections waiting (they can only be rejected)"));
  if (impact.workFromHome > 0) lines.push(plural(impact.workFromHome, "work from home request waiting", "work from home requests waiting"));
  if (impact.compOff > 0) lines.push(plural(impact.compOff, "comp-off request waiting", "comp-off requests waiting"));
  if (impact.overtime > 0) lines.push(plural(impact.overtime, "overtime claim waiting", "overtime claims waiting"));
  if (impact.payRequests > 0) lines.push(plural(impact.payRequests, "pay change waiting for approval", "pay changes waiting for approval"));
  if (impact.expenseClaims > 0) lines.push(plural(impact.expenseClaims, "expense claim that is not paid yet", "expense claims that are not paid yet"));
  if (impact.equipment > 0) lines.push(plural(impact.equipment, "item of equipment they still have", "items of equipment they still have"));
  return lines;
}

const MONTHS_NAMED = 6;
/** The payroll months the person drops out of, or null. The newest are named; the rest are counted. */
export function payrollLossLine(months: readonly string[]): string | null {
  if (months.length === 0) return null;
  const named = months.slice(-MONTHS_NAMED).map(monthLabel).join(", ");
  const earlier = months.length - MONTHS_NAMED;
  const rest = earlier > 0 ? ` and ${plural(earlier, "earlier month", "earlier months")}` : "";
  return `They are taken out of payroll for the whole month, days already worked included: ${named}${rest}. To pay them for one of these months, lock it before you change the type.`;
}

function ChangeWarning({ userId, next }: Readonly<{ userId: string; next: AccountType }>) {
  const toExternal = next === "EXTERNAL";
  const impact = useQuery({ queryKey: ["users", userId, "account-type-impact"], queryFn: () => userApi.accountTypeImpact(userId), enabled: toExternal, retry: false });
  if (!toExternal) {
    return (
      <p>They will count as an employee from the date under "Employed from": attendance, leave, payroll, HR lists and reports. Payroll months that are locked stay as they are.</p>
    );
  }
  const lines = impact.data ? impactLines(impact.data) : [];
  const payroll = impact.data ? payrollLossLine(impact.data.payrollMonths) : null;
  return (
    <div className="grid gap-1.5">
      <p>They will be left out of attendance, leave, payroll, HR lists and reports, and can no longer punch in or ask for leave. Payroll months that are locked, or were locked before, keep them.</p>
      {impact.isLoading && <p>Checking what is open for them...</p>}
      {impact.isError && <p>What is open for them could not be checked. Look at their leave, roster, exits and payroll before you save.</p>}
      {payroll && <p>{payroll}</p>}
      {lines.length > 0 && (
        <>
          <p className="font-medium">Still open for them:</p>
          <ul className="list-disc pl-5">
            {lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

const HINT = "Only employees count in attendance, leave, payroll, HR and reports.";

/** External to Employee: the save needs the day they are employed from. */
export const becomesEmployee = (saved: AccountType | undefined, next: AccountType): boolean => saved === "EXTERNAL" && next === "EMPLOYEE";

/**
 * The "Account type" field. `saved` is what the account has now (absent on the invite form). Without the right to change it, or for a
 * system account, the value is text.
 */
export function AccountTypeField({
  id,
  value,
  onChange,
  canChange,
  saved,
  userId,
  employedFrom = "",
  onEmployedFrom
}: Readonly<{
  id: string;
  value: AccountType;
  onChange: (next: AccountType) => void;
  canChange: boolean;
  saved?: AccountType;
  userId?: string;
  /** YYYY-MM-DD, asked for when an External person becomes an employee. */
  employedFrom?: string;
  onEmployedFrom?: (day: string) => void;
}>) {
  if (saved === "SYSTEM" || !canChange) {
    const why = saved === "SYSTEM" ? "The app uses this account. Its type can't be changed." : "Only a super admin can change this.";
    return <ReadOnlyField label="Account type" value={accountTypeLabels[saved ?? value]} hint={why} />;
  }
  const changed = saved !== undefined && userId !== undefined && value !== saved;
  return (
    <>
      <FormField label="Account type" htmlFor={id} hint={HINT}>
        <Select value={value} onValueChange={(v) => onChange(v as AccountType)}>
          <SelectTrigger id={id} className="min-h-[44px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="EMPLOYEE">{accountTypeLabels.EMPLOYEE}</SelectItem>
            <SelectItem value="EXTERNAL">{accountTypeLabels.EXTERNAL}</SelectItem>
          </SelectContent>
        </Select>
      </FormField>
      {changed && (
        <Alert variant="warning" className="sm:col-span-2" role="status">
          <AlertDescription>
            <ChangeWarning userId={userId} next={value} />
          </AlertDescription>
        </Alert>
      )}
      {becomesEmployee(saved, value) && onEmployedFrom && (
        <FormField label="Employed from (required)" htmlFor={`${id}-from`} hint="Leave, attendance and payroll count from this day. It is saved as the join date.">
          <Input id={`${id}-from`} type="date" required aria-invalid={employedFrom === ""} className="min-h-[44px]" value={employedFrom} onChange={(e) => onEmployedFrom(e.target.value)} />
        </FormField>
      )}
    </>
  );
}
