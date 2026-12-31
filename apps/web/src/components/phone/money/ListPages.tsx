/** The lists of the money pages and reports as rows in the phone design. */
import type { LucideIcon } from "lucide-react";
import { HR_REPORTS, HR_REPORT_GROUP_LABELS, hrReportGroups, type HrPayPersonRow, type HrPayrollMonthSummary, type HrReportKey, type HrReportListItem } from "@timesheet/shared";
import { checklistLine, lockedLine, monthStateText, monthTitle, payrollMonthPath, peopleChangeLine, peopleCountLine } from "../../../lib/hr-payroll";
import { shortDay } from "../../../lib/hr-exit-work";
import { PhoneItem, PhoneList, PhoneSection, Pill } from "../kit";
import "./money.css";

export function PhoneMonths({ rows }: Readonly<{ rows: HrPayrollMonthSummary[] }>) {
  return (
    <PhoneList label="Payroll months">
      {rows.map((m) => (
        <PhoneItem
          key={m.month}
          to={payrollMonthPath(m.month)}
          title={monthTitle(m.month)}
          text={
            <>
              {[peopleCountLine(m.people), lockedLine(m), peopleChangeLine(m), m.checklist ? checklistLine(m.checklist) : ""].filter(Boolean).join(" · ")}
              <span className="mn-badges">
                <Pill tone={m.state === "LOCKED" ? "good" : "plain"}>{monthStateText(m)}</Pill>
                {m.waitingForCaller && <Pill tone="warn">Waiting for you</Pill>}
              </span>
            </>
          }
        />
      ))}
    </PhoneList>
  );
}

const fullDay = (day: string) => `${shortDay(day)} ${day.slice(0, 4)}`;

export function PhonePayPeople({ rows }: Readonly<{ rows: readonly HrPayPersonRow[] }>) {
  return (
    <PhoneList label="People and their pay records">
      {rows.map((r) => (
        <PhoneItem
          key={r.person.id}
          to={`/app/people/pay/${encodeURIComponent(r.person.id)}`}
          title={r.person.name}
          text={
            <>
              {[r.designation, r.department].filter(Boolean).join(" · ")}
              <span className="mn-badges">
                {r.since ? <Pill>{`Pay since ${fullDay(r.since)}`}</Pill> : <Pill tone="warn">No record</Pill>}
                {r.upcomingFrom && <Pill>{`Changes on ${fullDay(r.upcomingFrom)}`}</Pill>}
                {r.waiting && <Pill tone="info">Waiting for approval</Pill>}
              </span>
            </>
          }
        />
      ))}
    </PhoneList>
  );
}

interface LibraryProps {
  items: HrReportListItem[];
  icons: Record<HrReportKey, LucideIcon>;
  tag: (item: HrReportListItem) => { text: string; variant: "warning" | "secondary" } | null;
}

export function PhoneLibrary({ items, icons, tag }: Readonly<LibraryProps>) {
  return (
    <div className="pm-page">
      {hrReportGroups.map((group) => {
        const rows = items.filter((i) => HR_REPORTS[i.key]?.group === group);
        if (rows.length === 0) return null;
        return (
          <PhoneSection key={group} title={HR_REPORT_GROUP_LABELS[group]}>
            <PhoneList>
              {rows.map((item) => {
                const marked = tag(item);
                return (
                  <PhoneItem
                    key={item.key}
                    icon={icons[item.key]}
                    to={`/app/people/reports/${item.key}`}
                    title={HR_REPORTS[item.key].label}
                    text={
                      <>
                        {HR_REPORTS[item.key].description}
                        {marked && <span className="mn-badges"><Pill tone={marked.variant === "warning" ? "warn" : "plain"}>{marked.text}</Pill></span>}
                      </>
                    }
                  />
                );
              })}
            </PhoneList>
          </PhoneSection>
        );
      })}
    </div>
  );
}
