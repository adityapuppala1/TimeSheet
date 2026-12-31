/** Shared pieces of the pay screens: a table that becomes cards on a phone, the "Restricted" tag, the parts of one pay. */
import { Lock } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { hrPayTotal, type HrPay, type HrPayComponent } from "@timesheet/shared";
import { cn } from "../../lib/utils";
import { allParts, basicWarning, money } from "../../lib/hr-pay";
import { usePhoneFrame } from "../../lib/phone-look";
import { PhoneRows } from "../phone/money/PhoneRows";
import { NoteBox, Tag } from "../exit-work/exit-ui";
import { HrEmptyState } from "../people/ui";
import { Button } from "../ui/button";

export const Restricted = () => <Tag tone="info">Restricted</Tag>;

export function PayNotFound() {
  return (
    <HrEmptyState
      icon={Lock}
      title="We could not find this page"
      description="It may not exist, or you may not have access to it. Both look the same on purpose."
      action={<Button asChild variant="outline" className="min-h-[44px]"><Link to="/app/my-work">Go to my work</Link></Button>}
    />
  );
}

export interface Column<T> {
  head: string;
  right?: boolean;
  /** Phone design: the figure in sight while the row is closed. */
  lead?: boolean;
  /** Phone design: in sight as well. */
  pin?: boolean;
  cell: (row: T) => ReactNode;
}

export function RTable<T>({ label, columns, rows, keyOf, dim, all }: Readonly<{ label: string; columns: ReadonlyArray<Column<T>>; rows: readonly T[]; keyOf: (row: T) => string; dim?: (row: T) => boolean; all?: boolean }>) {
  const phone = usePhoneFrame();
  if (phone) return <PhoneRows label={label} columns={columns} rows={rows} keyOf={keyOf} dim={dim} all={all} />;
  return (
    <table aria-label={label} className="w-full min-w-0 text-sm max-md:block">
      <thead className="max-md:hidden">
        <tr className="border-b border-border text-xs text-muted-foreground">
          {columns.map((c) => <th key={c.head} scope="col" className={cn("px-2 py-2 font-medium", c.right ? "text-right" : "text-left")}>{c.head}</th>)}
        </tr>
      </thead>
      <tbody className="max-md:block">
        {rows.map((row) => (
          <tr key={keyOf(row)} className={cn("border-b border-border last:border-0 max-md:grid max-md:gap-1 max-md:py-3", dim?.(row) && "text-muted-foreground")}>
            {columns.map((c) => (
              <td key={c.head} className={cn("min-w-0 break-words px-2 py-2.5 align-top max-md:flex max-md:items-start max-md:justify-between max-md:gap-3 max-md:p-0", c.right && "md:text-right")}>
                <span aria-hidden="true" className="shrink-0 text-xs text-muted-foreground md:hidden">{c.head}</span>
                <div className="min-w-0 max-md:text-right">{c.cell(row)}</div>
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function PayParts({ pay, components }: Readonly<{ pay: HrPay; components: readonly HrPayComponent[] }>) {
  const rows = [...allParts(components, pay).map((l) => ({ label: l.label, amount: l.amount, total: false })), { label: "Total", amount: hrPayTotal(pay), total: true }];
  return (
    <dl className="grid min-w-0 divide-y divide-border text-sm">
      {rows.map((r) => (
        <div key={r.label} className={cn("flex justify-between gap-3 py-2", r.total && "font-semibold")}>
          <dt className="min-w-0 break-words">{r.label}</dt>
          <dd className="tabular-nums">{money(r.amount, pay.currency)}</dd>
        </div>
      ))}
    </dl>
  );
}

export function BasicWarning({ pay, min, after }: Readonly<{ pay: Pick<HrPay, "lines">; min: number; after: string }>) {
  const warning = basicWarning(pay, min, after);
  if (!warning) return null;
  return (
    <NoteBox tone="warn" role="status">
      <span className="font-semibold">{warning.head}</span> {warning.rest}
    </NoteBox>
  );
}
