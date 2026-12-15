/** The payroll preview table with its TOTAL row (extracted from PayrollExport; shared with People > Payroll). */
import { PREVIEW_ROWS, monthLabel, optionalColumns, type PayrollReportDto, type PayrollRowDto } from "../../lib/payroll";

type Num = (r: PayrollRowDto) => number | undefined;

export function PayrollPreviewTable({ report }: Readonly<{ report: PayrollReportDto }>) {
  const opt = optionalColumns(report);
  const cols: Array<[string, Num]> = [
    ["Working", (r) => r.workingDays],
    ["Present", (r) => r.present],
    ["Leave", (r) => r.leaveDays],
    ["Unpaid leave", (r) => r.unpaidLeave],
    ["Holidays", (r) => r.holidays],
    ["Weekly offs", (r) => r.weeklyOffs],
    ["Absent", (r) => r.absent],
    ...(opt.late ? ([["Late", (r) => r.lateCount]] as Array<[string, Num]>) : []),
    ...(opt.lateMarks ? ([["Late-mark unpaid", (r) => r.lateMarkUnpaidDays]] as Array<[string, Num]>) : []),
    ...(opt.workHours ? ([["Overtime h", (r) => r.workOvertimeHours], ["Short h", (r) => r.workShortHours]] as Array<[string, Num]>) : []),
    ["Auto-closed", (r) => r.autoClosedDays],
    ["Loss of pay", (r) => r.lossOfPayDays],
    ["Payable", (r) => r.payableDays],
    ["Pending", (r) => r.pendingTotal]
  ];
  const rows = report.rows.slice(0, PREVIEW_ROWS);
  const total = (pick: Num) => Math.round(report.rows.reduce((s, r) => s + (pick(r) ?? 0), 0) * 100) / 100;
  if (report.rows.length === 0) return <p className="text-xs text-muted-foreground">Nobody to pay for this month with these filters.</p>;
  return (
    <div className="grid gap-1">
      <p className="text-xs text-muted-foreground md:hidden">Scroll for more columns.</p>
      <div tabIndex={0} aria-label={`Payroll preview for ${monthLabel(report.month)}, scrollable`} className="focus-ring max-h-[28rem] min-w-0 overflow-auto rounded-md border border-border">
        <table className="w-full text-xs">
          <caption className="sr-only">Payroll preview for {monthLabel(report.month)}</caption>
          <thead className="sticky top-0 bg-muted text-left">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">
                Person
              </th>
              {cols.map(([h]) => (
                <th key={h} scope="col" className="whitespace-nowrap px-2 py-2 text-right font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.userId} className="border-t border-border">
                <th scope="row" className="max-w-[14rem] truncate px-3 py-1.5 text-left font-normal">
                  {r.name}
                  {r.employeeCode ? <span className="ml-1 text-muted-foreground">({r.employeeCode})</span> : null}
                  {r.hr && r.hr.status !== "ACTIVE" ? <span className="ml-1 text-muted-foreground">{r.hr.status === "NEW" ? "Joined" : "Leaving"}</span> : null}
                </th>
                {cols.map(([h, pick]) => (
                  <td key={h} className="px-2 py-1.5 text-right tabular-nums">
                    {pick(r) ?? 0}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          <tfoot className="sticky bottom-0 bg-muted font-semibold">
            <tr className="border-t border-border">
              <th scope="row" className="px-3 py-2 text-left">
                Total ({report.totals.people})
              </th>
              {cols.map(([h, pick]) => (
                <td key={h} className="px-2 py-2 text-right tabular-nums">
                  {total(pick)}
                </td>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>
      {report.rows.length > PREVIEW_ROWS && (
        <p className="text-xs text-muted-foreground">
          Showing the first {PREVIEW_ROWS} of {report.rows.length} people; the totals and both files include everyone.
        </p>
      )}
    </div>
  );
}
