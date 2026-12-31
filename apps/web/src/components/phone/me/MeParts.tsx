/** The top of "Me" and the person's own pages in the phone design: who they are, the days off left, and each page in its section. */
import { ChevronRight } from "lucide-react";
import { Link } from "react-router";
import type { AuthUser } from "@timesheet/shared";
import { initialsFor } from "../../AccountMenu";
import { navLabel, type useVisibleNav } from "../../Sidebar";
import { useLeaveBalances, useLeaveEnabled } from "../../attendance/use-leave";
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
  return <Figures of={rows.map((b) => ({ value: balanceBar(b).left, label: `${b.leaveType.name}, days left`, to: "/app/attendance/leave" }))} />;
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

export function MeSections({ items, user }: Readonly<{ items: Item[]; user: AuthUser }>) {
  return (
    <>
      {sectionsOf(items).map((section) => (
        <PhoneSection key={section.title} title={section.title}>
          <PhoneList>
            {section.rows.map((item) => (
              <PhoneItem key={item.to} icon={item.icon} title={navLabel(item, user)} to={item.to} />
            ))}
          </PhoneList>
        </PhoneSection>
      ))}
    </>
  );
}
