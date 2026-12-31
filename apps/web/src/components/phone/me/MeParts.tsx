/** The top of "Me" and the person's own pages in the phone design: who they are, the days off left, and each page in its section. */
import { ChevronRight, ReceiptText, type LucideIcon } from "lucide-react";
import { Link } from "react-router";
import type { AuthUser } from "@timesheet/shared";
import { initialsFor } from "../../AccountMenu";
import { navLabel, type useVisibleNav } from "../../Sidebar";
import { useLeaveBalances, useLeaveEnabled } from "../../attendance/use-leave";
import { NextYearLeave } from "../../attendance/NextYearLeave";
import { useIsEmployee } from "../../attendance/WorkFromHome";
import { pageAllowed } from "../../../lib/module-access";
import { useSalaryModule } from "../../../lib/use-hr-salary";
import { Avatar, AvatarFallback, AvatarImage } from "../../ui/avatar";
import { fileUrl } from "../../../services/api";
import { balanceBar } from "../time/model";
import { Figures, PhoneHero, PhoneItem, PhoneList, PhoneSection } from "../kit";
import "./me.css";

type Item = ReturnType<typeof useVisibleNav>[number];

const roleName = (role: string) => role.charAt(0) + role.slice(1).toLowerCase().replaceAll("_", " ");

export function MeHero({ user }: Readonly<{ user: AuthUser }>) {
  const photo = fileUrl(user.avatarUrl);
  return (
    <PhoneHero title="Me">
      <Link to="/app/profile" className="pm-who focus-ring">
        <Avatar className="pm-face">
          {photo ? <AvatarImage src={photo} alt="" /> : null}
          <AvatarFallback>{initialsFor(user.name)}</AvatarFallback>
        </Avatar>
        <span>
          <strong>{user.name}</strong>
          <small>{`${roleName(user.role)}, ${user.email}`}</small>
        </span>
        <ChevronRight aria-hidden="true" className="size-5 shrink-0" />
      </Link>
    </PhoneHero>
  );
}

/** As the leave screens count them, one figure for each of the first kinds of leave. */
export function MeFigures() {
  const enabled = useLeaveEnabled();
  const balances = useLeaveBalances(enabled);
  const rows = (balances.data?.balances ?? []).slice(0, 3);
  if (!enabled || rows.length === 0) return null;
  return (
    <>
      <Figures of={rows.map((b) => ({ value: balanceBar(b).left, label: `${b.leaveType.name}, days left`, to: "/app/attendance/leave" }))} />
      <NextYearLeave className="px-1" />
    </>
  );
}

const SECTIONS: ReadonlyArray<{ title: string; paths: string[] }> = [
  { title: "Pay and benefits", paths: ["/app/my-pay", "/app/my-salary", "/app/my-tax", "/app/expenses", "/app/benefits", "/app/my-assets"] },
  { title: "Growth", paths: ["/app/my-goals", "/app/my-reviews", "/app/training", "/app/learning"] },
  { title: "Company", paths: ["/app/announcements", "/app/surveys", "/app/hr-help"] }
];

export function sectionsOf<T extends { to: string }>(items: T[]) {
  const named = SECTIONS.map((s) => ({ title: s.title, rows: s.paths.flatMap((p) => items.filter((i) => i.to === p)) }));
  const rest = items.filter((i) => !SECTIONS.some((s) => s.paths.includes(i.to)));
  return [...named, { title: "More of mine", rows: rest }].filter((s) => s.rows.length > 0);
}

const PAYSLIPS = "/app/my-salary";

/**
 * "Payslips" under that word, for an employee wherever salary is switched on: the page lists them, or says why there are none.
 * The menu has the page only once the company shares results, so without this nobody would find the answer.
 */
export function withPayslips<T extends { to: string; label: string; icon: LucideIcon }>(items: T[], salaryOn: boolean): Array<T | { to: string; label: string; icon: LucideIcon }> {
  if (!salaryOn) return items;
  const payslips = { ...items.find((i) => i.to === PAYSLIPS), to: PAYSLIPS, label: "Payslips", icon: ReceiptText };
  return items.some((i) => i.to === PAYSLIPS) ? items.map((i) => (i.to === PAYSLIPS ? payslips : i)) : [...items, payslips];
}

export function MeSections({ items, user }: Readonly<{ items: Item[]; user: AuthUser }>) {
  const salary = useSalaryModule();
  const employee = useIsEmployee();
  const rows = withPayslips(items, salary.entitled && salary.enabled && employee && pageAllowed(user, PAYSLIPS));
  return (
    <>
      {sectionsOf(rows).map((section) => (
        <PhoneSection key={section.title} title={section.title}>
          <PhoneList>
            {section.rows.map((item) => (
              <PhoneItem key={item.to} icon={item.icon} title={item.to === PAYSLIPS ? item.label : navLabel(item as Item, user)} to={item.to} />
            ))}
          </PhoneList>
        </PhoneSection>
      ))}
    </>
  );
}
