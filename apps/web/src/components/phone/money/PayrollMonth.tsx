/** One payroll month in the phone design: state and total in the dark head, what blocks it first, then the people; the main action at the foot. */
import type { ComponentProps, ReactNode } from "react";
import type { HrPayrollMonthView } from "@timesheet/shared";
import { lockedLine, monthStateText, monthTitle } from "../../../lib/hr-payroll";
import { PREVIEW_ROWS, optionalColumns, previewColumns, previewTotal, type PayrollReportDto, type PayrollRowDto } from "../../../lib/payroll";
import { PayrollPreviewTable } from "../../attendance/PayrollPreviewTable";
import { Button } from "../../ui/button";
import { Figures, PhoneFoot, PhoneHead, PhoneHero, PhoneSection, Steps } from "../kit";
import { Fold, PhoneRows, type PhoneColumn } from "./PhoneRows";
import "./money.css";

export interface MonthAction {
  key: string;
  label: string;
  icon?: (props: ComponentProps<"svg">) => ReactNode;
  variant: "default" | "outline";
  run: () => void;
}

const count = (value: number | null) => (value === null ? "–" : value.toLocaleString("en-US"));

function Head({ month, v }: Readonly<{ month: string; v: HrPayrollMonthView | undefined }>) {
  if (!v) return <PhoneHead title={monthTitle(month)} />;
  return (
    <PhoneHero title={monthTitle(month)} text={lockedLine(v) || monthStateText(v)}>
      <p className="pm-money">{`${count(v.totals.paidDays)} paid days`}</p>
      <p className="pm-hero-line">{`People ${count(v.people)}`}</p>
    </PhoneHero>
  );
}

function ActionButton({ action, variant }: Readonly<{ action: MonthAction; variant: MonthAction["variant"] }>) {
  const Icon = action.icon;
  return (
    <Button variant={variant} onClick={action.run}>
      {Icon && <Icon className="mr-1.5 h-4 w-4" aria-hidden="true" />}
      {action.label}
    </Button>
  );
}

const personColumns = (report: PayrollReportDto): PhoneColumn<PayrollRowDto>[] => [
  {
    head: "Person",
    cell: (r) => (
      <>
        <span className="font-semibold">{r.name}</span>
        {r.employeeCode ? <span className="text-muted-foreground">{` (${r.employeeCode})`}</span> : null}
        {r.hr && r.hr.status !== "ACTIVE" ? <span className="text-muted-foreground">{r.hr.status === "NEW" ? " Joined" : " Leaving"}</span> : null}
      </>
    )
  },
  ...previewColumns(optionalColumns(report)).map(([head, pick]) => ({ head, right: true, lead: head === "Payable", cell: (r: PayrollRowDto) => pick(r) ?? 0 }))
];

const totals = (report: PayrollReportDto): Array<[string, number]> => previewColumns(optionalColumns(report)).map(([h, pick]) => [h, previewTotal(report, pick)]);

export function PayrollPeople({ report }: Readonly<{ report: PayrollReportDto }>) {
  if (report.rows.length === 0) return <p className="text-sm text-muted-foreground">Nobody to pay for this month with these filters.</p>;
  const columns = personColumns(report);
  return (
    <div className="mn-rows">
      <div className="mn-row" data-strong="">
        <div className="mn-title">{`Total (${report.totals.people})`}</div>
        <Figures of={totals(report).filter(([h]) => h === "Payable" || h === "Loss of pay").map(([h, value]) => ({ label: h, value }))} />
        <Fold summary="All totals">
          <dl className="mn-pairs">
            {totals(report).map(([h, value]) => (
              <div key={h}>
                <dt>{h}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </Fold>
      </div>
      <PhoneRows label="Payroll preview by person" columns={columns} rows={report.rows.slice(0, PREVIEW_ROWS)} keyOf={(r) => r.userId} wide={<PayrollPreviewTable report={report} />} />
      {report.rows.length > PREVIEW_ROWS && <p className="text-sm text-muted-foreground">{`Showing the first ${PREVIEW_ROWS} of ${report.rows.length} people; the totals and both files include everyone.`}</p>}
    </div>
  );
}

interface Props {
  month: string;
  v: HrPayrollMonthView | undefined;
  steps: ReadonlyArray<{ id: string; label: string }>;
  current: number;
  actions: MonthAction[];
  /** The banners, loading and error of the page, and the state of the month. */
  top: ReactNode;
  /** What blocks the lock. */
  decide: ReactNode;
  children: ReactNode;
}

export function PhonePayrollMonth({ month, v, steps, current, actions, top, decide, children }: Readonly<Props>) {
  // The step that moves the month on; on a locked month that is the export.
  const main = actions.find((a) => a.variant === "default") ?? actions.find((a) => a.key === "export") ?? actions[0];
  const others = actions.filter((a) => a !== main);
  return (
    <div className="pm-page">
      <Head month={month} v={v} />
      {top}
      {v && (
        <>
          {decide}
          <Figures of={[{ label: "Joined", value: count(v.newPeople) }, { label: "Leaving", value: count(v.leavers) }, { label: "Loss of pay days", value: count(v.totals.lopDays) }, { label: "Pending items", value: count(v.totals.pendingItems) }]} />
          <PhoneSection title="Steps">
            <Steps of={steps.map((s, i) => ({ title: s.label, state: stepState(i, current) }))} />
          </PhoneSection>
          {others.length > 0 && <div className="mn-acts">{others.map((a) => <ActionButton key={a.key} action={a} variant="outline" />)}</div>}
          {children}
        </>
      )}
      {main && (
        <PhoneFoot>
          <div className="mn-acts w-full">
            <ActionButton action={main} variant="default" />
          </div>
        </PhoneFoot>
      )}
    </div>
  );
}

function stepState(i: number, current: number): "done" | "now" | "next" {
  if (i === current) return "now";
  return i < current ? "done" : "next";
}
