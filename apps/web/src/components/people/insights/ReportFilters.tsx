/** The filters of one report, as HR_REPORTS names them. Every value lives in the address. */
import { useId, type ReactNode } from "react";
import type { HrNamed } from "@timesheet/shared";
import {
  HR_REPORTS,
  HR_REPORT_BREAKDOWN_LABELS,
  HR_REPORT_PERIOD_LABELS,
  hrHalfYearMonths,
  hrReportPeriods,
  type HrReportFilterKey,
  type HrReportKey,
  type HrReportOptions
} from "@timesheet/shared";
import { EMPLOYMENT_TYPE_OPTIONS } from "../../../lib/employment-type";
import { HR_SELECT_CLASS } from "../hr-org-ui";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";

interface Choice {
  value: string;
  label: string;
}
const named = (list: HrNamed[] | undefined, all: string): Choice[] => [{ value: "", label: all }, ...(list ?? []).map((n) => ({ value: n.id, label: n.name }))];
const halfLabel = (half: string) => {
  const { from, to } = hrHalfYearMonths(half);
  return `${half.slice(5)} ${half.slice(0, 4)} (${from} to ${to})`;
};

type Options = HrReportOptions | undefined;
/** Each filter's label and choices. */
const SELECTS: Record<Exclude<HrReportFilterKey, "period">, { label: string; choices: (o: Options) => Choice[] }> = {
  departmentId: { label: "Department", choices: (o) => named(o?.departments, "All departments") },
  siteId: { label: "Site", choices: (o) => named(o?.sites, "All sites") },
  employmentType: { label: "Employment type", choices: () => [{ value: "", label: "All types" }, ...EMPLOYMENT_TYPE_OPTIONS.map(([value, label]) => ({ value, label }))] },
  jobId: { label: "Job", choices: (o) => named(o?.jobs, "All jobs") },
  cycleId: { label: "Review cycle", choices: (o) => (o?.cycles ?? []).map((c) => ({ value: c.id, label: c.name })) },
  half: { label: "Twelve months to", choices: (o) => (o?.halves ?? []).map((h) => ({ value: h, label: halfLabel(h) })) }
};

function Field({ label, children }: Readonly<{ label: string; children: (id: string) => ReactNode }>) {
  const id = useId();
  return (
    <div className="grid min-w-0 content-start gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children(id)}
    </div>
  );
}

function Select({ label, value, choices, onChange }: Readonly<{ label: string; value: string; choices: Choice[]; onChange: (v: string) => void }>) {
  return (
    <Field label={label}>
      {(id) => (
        <select id={id} className={HR_SELECT_CLASS} value={value} onChange={(e) => onChange(e.target.value)}>
          {choices.map((c) => (
            <option key={c.value} value={c.value}>{c.label}</option>
          ))}
        </select>
      )}
    </Field>
  );
}

export function ReportFilterBar({
  report,
  values,
  used,
  options,
  onChange
}: Readonly<{ report: HrReportKey; values: Record<string, string>; used?: Record<string, string | undefined>; options: Options; onChange: (name: string, value: string) => void }>) {
  const definition = HR_REPORTS[report];
  // What the server really used fills a filter the address leaves open.
  const shown = (name: string, fallback: string) => values[name] ?? used?.[name] ?? fallback;
  const period = shown("period", "LAST_12_MONTHS");
  return (
    <div className="grid min-w-0 gap-3 sm:grid-cols-[repeat(auto-fit,minmax(170px,1fr))]">
      {definition.filters.map((filter) => {
        if (filter === "period") {
          return <Select key={filter} label="Period" value={period} choices={hrReportPeriods.map((p) => ({ value: p, label: HR_REPORT_PERIOD_LABELS[p] }))} onChange={(v) => onChange("period", v)} />;
        }
        const select = SELECTS[filter];
        const choices = select.choices(options);
        return <Select key={filter} label={select.label} value={shown(filter, choices[0]?.value ?? "")} choices={choices} onChange={(v) => onChange(filter, v)} />;
      })}
      {definition.filters.includes("period") && period === "CUSTOM" &&
        (["from", "to"] as const).map((name) => (
          <Field key={name} label={name === "from" ? "From" : "To"}>
            {(id) => <Input id={id} type="date" className="min-h-[44px]" value={values[name] ?? ""} onChange={(e) => onChange(name, e.target.value)} />}
          </Field>
        ))}
      {definition.by.length > 1 && (
        <Select label="Group by" value={shown("by", definition.by[0]!)} choices={definition.by.map((b) => ({ value: b, label: HR_REPORT_BREAKDOWN_LABELS[b] }))} onChange={(v) => onChange("by", v)} />
      )}
    </div>
  );
}
