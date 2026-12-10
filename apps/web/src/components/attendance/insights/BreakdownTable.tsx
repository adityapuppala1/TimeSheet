/**
 * Breakdown by department, manager or location. Sortable; clicking a group narrows the whole Team
 * view to it (the same URL filters as the filter bar). Groups under the workspace's minimum size
 * show "hidden" rather than a figure that would describe one person.
 */
import { ArrowDown, ArrowUp, ArrowUpDown, EyeOff } from "lucide-react";
import { useMemo, useState } from "react";
import { pctText } from "../../../lib/attendance-analytics";
import { sortBreakdown, type BreakdownSortKey, type BreakdownView } from "../../../lib/attendance-insights";
import type { FilterDimension } from "../../../lib/team-filters";
import { cn } from "../../../lib/utils";
import type { TeamBreakdownDimension } from "../../../services/attendance-api";
import { Segmented } from "../attendance-ui";

export const DIMENSION_OPTIONS: ReadonlyArray<{ value: TeamBreakdownDimension; label: string; filter: FilterDimension }> = [
  { value: "department", label: "Department", filter: "dept" },
  { value: "manager", label: "Manager", filter: "mgr" },
  { value: "site", label: "Location", filter: "site" }
];

const COLUMNS: ReadonlyArray<{ key: BreakdownSortKey; label: string; align?: "right" }> = [
  { key: "label", label: "Group" },
  { key: "people", label: "People", align: "right" },
  { key: "presenceRate", label: "Attendance" },
  { key: "lateDays", label: "Late", align: "right" },
  { key: "unexplained", label: "Unexplained days", align: "right" },
  { key: "overtimeHours", label: "Overtime h", align: "right" },
  { key: "shortDays", label: "Short days", align: "right" }
];

const WORK_KEYS: ReadonlySet<BreakdownSortKey> = new Set(["overtimeHours", "shortDays"]);

function ariaSort(sort: { key: BreakdownSortKey; dir: "asc" | "desc" }, key: BreakdownSortKey): "ascending" | "descending" | "none" {
  if (sort.key !== key) return "none";
  return sort.dir === "asc" ? "ascending" : "descending";
}

function SortIcon({ active, dir }: Readonly<{ active: boolean; dir: "asc" | "desc" }>) {
  if (!active) return <ArrowUpDown className="h-3 w-3 opacity-50" aria-hidden="true" />;
  return dir === "asc" ? <ArrowUp className="h-3 w-3" aria-hidden="true" /> : <ArrowDown className="h-3 w-3" aria-hidden="true" />;
}

function RateBar({ rate }: Readonly<{ rate: number | null }>) {
  return (
    <div className="flex min-w-[7rem] items-center gap-2">
      <div className="h-2 w-20 shrink-0 overflow-hidden rounded-full bg-muted" aria-hidden="true">
        <div className="h-full rounded-full" style={{ width: `${Math.round((rate ?? 0) * 100)}%`, background: "hsl(var(--status-present))" }} />
      </div>
      <span className="tabular-nums">{pctText(rate)}</span>
    </div>
  );
}

export function BreakdownTable({ dimension, onDimension, rows, lateness, minGroupSize, onPick }: Readonly<{
  dimension: TeamBreakdownDimension;
  onDimension: (d: TeamBreakdownDimension) => void;
  rows: readonly BreakdownView[];
  lateness: boolean;
  minGroupSize: number;
  onPick: (dimension: TeamBreakdownDimension, value: string) => void;
}>) {
  const [sort, setSort] = useState<{ key: BreakdownSortKey; dir: "asc" | "desc" }>({ key: "people", dir: "desc" });
  const sorted = useMemo(() => sortBreakdown(rows, sort.key, sort.dir), [rows, sort]);
  // Worked-hours columns: the server sends them (null for a hidden group) only while that feature is on.
  const work = rows.some((r) => r.overtimeHours !== undefined);
  const columns = COLUMNS.filter((c) => (lateness || c.key !== "lateDays") && (work || !WORK_KEYS.has(c.key)));
  const toggle = (key: BreakdownSortKey) => setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "label" ? "asc" : "desc" }));
  return (
    <div className="grid min-w-0 gap-2">
      <Segmented label="Break down by" value={dimension} onChange={onDimension} options={DIMENSION_OPTIONS.map((o) => ({ value: o.value, label: o.label }))} className="w-full sm:w-fit" />
      <div className="min-w-0 overflow-x-auto rounded-lg border border-border">
        <table className="w-full min-w-[34rem] text-sm">
          <caption className="sr-only">Attendance by {dimension}. Activate a row to filter the page to that group.</caption>
          <thead className="bg-muted/40 text-xs text-muted-foreground">
            <tr>
              {columns.map((c) => (
                <th key={c.key} scope="col" className={cn("px-3 py-2 font-semibold", c.align === "right" ? "text-right" : "text-left")} aria-sort={ariaSort(sort, c.key)}>
                  <button type="button" className={cn("focus-ring inline-flex items-center gap-1 rounded-sm", c.align === "right" && "flex-row-reverse")} onClick={() => toggle(c.key)}>
                    {c.label}
                    <SortIcon active={sort.key === c.key} dir={sort.dir} />
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => (
              <tr key={r.filterValue} className="cursor-pointer border-t border-border hover:bg-muted/40" onClick={() => onPick(dimension, r.filterValue)}>
                <th scope="row" className="max-w-[16rem] px-3 py-2 text-left font-medium">
                  <button type="button" className="focus-ring max-w-full truncate rounded-sm text-left underline-offset-2 hover:underline" aria-label={`Show only ${r.label}`} onClick={(e) => { e.stopPropagation(); onPick(dimension, r.filterValue); }}>
                    {r.label}
                  </button>
                </th>
                <td className="px-3 py-2 text-right tabular-nums">{r.people}</td>
                {r.suppressed ? (
                  <td colSpan={columns.length - 2} className="px-3 py-2 text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1.5"><EyeOff className="h-3.5 w-3.5" aria-hidden="true" />Hidden to protect individuals (under {minGroupSize} people)</span>
                  </td>
                ) : (
                  <>
                    <td className="px-3 py-2"><RateBar rate={r.presenceRate} /></td>
                    {lateness && <td className="px-3 py-2 text-right tabular-nums">{r.lateDays ?? "—"}</td>}
                    <td className="px-3 py-2 text-right tabular-nums">{r.unexplained ?? "—"}</td>
                    {work && <td className="px-3 py-2 text-right tabular-nums">{r.overtimeHours ?? "—"}</td>}
                    {work && <td className="px-3 py-2 text-right tabular-nums">{r.shortDays ?? "—"}</td>}
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
