/** "My pay" (yearly pay) and "My salary" (approved months) in the phone design: the newest figure on a dark head, then the rest. */
import { CircleHelp, Percent } from "lucide-react";
import { HR_PAY_NOTE, HR_PAY_NOTE_WITH_SALARY, HR_PAY_REASON_LABELS, type HrMyPay, type HrSalaryMine } from "@timesheet/shared";
import { Link } from "react-router";
import { GoodNews } from "../objects/GoodNews";
import { money } from "../../../lib/hr-pay";
import { dayName, inr, monthName } from "../../../lib/hr-salary";
import { useAuthStore } from "../../../store/auth";
import { navLabel, useVisibleNav } from "../../Sidebar";
import { NoteBox, WorkCard } from "../../exit-work/exit-ui";
import { PayParts } from "../../pay/pay-ui";
import { PayslipList } from "../../salary/files/PayslipList";
import { OwnPayments } from "../../salary/leaving/OwnSettlement";
import { ApprovalEnded, TrialNote } from "../../salary/salary-ui";
import { PhoneHead, PhoneHero, PhoneItem, PhoneList, PhoneSection } from "../kit";
import "./me.css";

type Month = HrSalaryMine["months"][number];
type PayRecord = HrMyPay["records"][number];

const monthPath = (month: string) => `/app/my-salary/${encodeURIComponent(month)}`;

function paidText(m: Month): string {
  if (m.settlement) return `Final settlement. Last working day ${dayName(m.settlement.lastDay)}.`;
  return m.paidOn ? `Paid on ${dayName(m.paidOn)}` : "Approved, payment not recorded yet";
}

function NewestMonth({ newest }: Readonly<{ newest: Month }>) {
  return (
    <PhoneHero title="My salary" text={`Net pay, ${monthName(newest.month)}`}>
      <p className="pm-money">{inr(newest.netPay)}</p>
      <p className="pm-hero-line">{paidText(newest)}</p>
      <Link to={monthPath(newest.month)} className="phone-hero-button focus-ring grid place-items-center">
        See what makes it up
      </Link>
    </PhoneHero>
  );
}

function Settlements({ months }: Readonly<{ months: Month[] }>) {
  return months.map((m) =>
    m.settlement ? (
      <div key={m.month} className="phone-card text-sm">
        <p className="font-semibold">{`Payments of your final settlement, ${monthName(m.month)}`}</p>
        <OwnPayments settlement={m.settlement} of={`your final settlement of ${monthName(m.month)}`} />
      </div>
    ) : null
  );
}

/** Where a question about pay leads, as far as this person has those pages. */
function PayLinks() {
  const user = useAuthStore((s) => s.user);
  const rows = useVisibleNav().filter((i) => i.to === "/app/my-tax" || i.to === "/app/hr-help");
  if (rows.length === 0) return null;
  return (
    <PhoneList>
      {rows.map((i) => (
        <PhoneItem key={i.to} icon={i.to === "/app/my-tax" ? Percent : CircleHelp} to={i.to} title={i.to === "/app/my-tax" ? navLabel(i, user) : "Something looks wrong"} text={i.to === "/app/my-tax" ? undefined : "Ask HR"} />
      ))}
    </PhoneList>
  );
}

export function PhoneSalary({ data }: Readonly<{ data: HrSalaryMine }>) {
  const months = [...data.months].sort((a, b) => b.month.localeCompare(a.month));
  const [newest, ...earlier] = months;
  return (
    <div className="pm-page">
      <GoodNews kind="payslip" items={data.months.map((m) => ({ id: m.month, done: true }))} />
      {newest ? <NewestMonth newest={newest} /> : <PhoneHead title="My salary" text="A month shows here once its salary run is approved. A trial never does." />}
      <TrialNote text={data.notChecked} />
      <ApprovalEnded text={data.approvalEnded} />
      {earlier.length > 0 && (
        <PhoneSection title="Earlier months">
          <PhoneList label="Your approved months">
            {earlier.map((m) => (
              <PhoneItem key={m.month} to={monthPath(m.month)} title={monthName(m.month)} text={paidText(m)} end={<span className="pm-amount">{inr(m.netPay)}</span>} />
            ))}
          </PhoneList>
        </PhoneSection>
      )}
      <Settlements months={months} />
      <PayslipList />
      <PayLinks />
      <p className="text-sm text-muted-foreground">These are your approved results, not a payslip. Your payslips are listed here too.</p>
    </div>
  );
}

function Earlier({ records }: Readonly<{ records: PayRecord[] }>) {
  if (records.length === 0) return null;
  return (
    <PhoneSection title="Earlier">
      <PhoneList>
        {records.map((r) => (
          <PhoneItem key={r.id} title={`${money(r.total, r.pay.currency)} a year`} text={`From ${dayName(r.effectiveFrom)} · ${HR_PAY_REASON_LABELS[r.reason]}`} />
        ))}
      </PhoneList>
    </PhoneSection>
  );
}

export function PhonePay({ data, withSalary, since }: Readonly<{ data: HrMyPay; withSalary: boolean; since: (day: string) => string }>) {
  const current = data.records.find((r) => r.state === "CURRENT");
  return (
    <div className="pm-page">
      {current ? (
        <PhoneHero title="My pay" text="Your pay now, a year">
          <p className="pm-money">{money(current.total, current.pay.currency)}</p>
          <p className="pm-hero-line">{`From ${since(current.effectiveFrom)}`}</p>
        </PhoneHero>
      ) : (
        <PhoneHead title="My pay" text="No pay record yet. Ask HR if you need your figures." />
      )}
      {current && (
        <WorkCard title="What makes it up">
          <PayParts pay={current.pay} components={data.components ?? []} />
          <NoteBox>{withSalary ? HR_PAY_NOTE_WITH_SALARY : HR_PAY_NOTE}</NoteBox>
        </WorkCard>
      )}
      <Earlier records={data.records.filter((r) => r.state === "PAST")} />
    </div>
  );
}
