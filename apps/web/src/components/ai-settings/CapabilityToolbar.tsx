/** Search, status filter, sort and area chips, laid out like the Email templates toolbar. */
import { Search, X } from "lucide-react";
import { cn } from "../../lib/utils";
import type { CapabilityArea } from "../../services/api";
import { Input } from "../ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import {
  CAPABILITY_AREAS,
  CAPABILITY_SORT_LABEL,
  CAPABILITY_STATUS_LABEL,
  type CapabilityFilter,
  type CapabilitySort,
  type CapabilityStatus
} from "./capability-filters";

function Chip({ label, count, active, onClick }: Readonly<{ label: string; count: number; active: boolean; onClick: () => void }>) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      disabled={count === 0 && !active}
      className={cn(
        "focus-ring inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium whitespace-nowrap transition motion-reduce:transition-none disabled:cursor-not-allowed disabled:opacity-40",
        active ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background hover:border-primary/40 hover:bg-muted"
      )}
    >
      {label}
      <span className={cn("tabular-nums", active ? "opacity-90" : "text-muted-foreground")}>{count}</span>
    </button>
  );
}

export function CapabilityToolbar({
  filter,
  counts,
  areas,
  onChange
}: Readonly<{
  filter: CapabilityFilter;
  counts: Map<CapabilityArea, number>;
  /** The areas the catalogue actually has. */
  areas: Set<CapabilityArea>;
  onChange: (patch: Partial<CapabilityFilter>) => void;
}>) {
  const total = [...counts.values()].reduce((sum, n) => sum + n, 0);
  return (
    <div className="grid min-w-0 gap-3 rounded-lg border border-border p-3">
      <div className="flex flex-col gap-2 md:flex-row md:items-center">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            value={filter.search}
            onChange={(e) => onChange({ search: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Escape" && filter.search) {
                e.preventDefault();
                onChange({ search: "" });
              }
            }}
            placeholder="Search capabilities…"
            aria-label="Search capabilities"
            className="h-11 pr-12 pl-9"
          />
          {filter.search && (
            <button
              type="button"
              onClick={() => onChange({ search: "" })}
              aria-label="Clear search"
              className="focus-ring absolute top-0 right-0 grid h-11 w-11 place-items-center rounded-md text-muted-foreground hover:text-foreground"
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          )}
        </div>
        <div className="grid grid-cols-2 gap-2 md:flex">
          <Select value={filter.status} onValueChange={(v) => onChange({ status: v as CapabilityStatus })}>
            <SelectTrigger className="h-11 w-full md:w-[180px]" aria-label="Filter by status">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(CAPABILITY_STATUS_LABEL).map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={filter.sort} onValueChange={(v) => onChange({ sort: v as CapabilitySort })}>
            <SelectTrigger className="h-11 w-full md:w-[170px]" aria-label="Sort capabilities">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(CAPABILITY_SORT_LABEL).map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      {/* One row that scrolls sideways on a phone; wraps once there is room. */}
      <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 py-1 md:flex-wrap md:overflow-visible" role="group" aria-label="Filter by area">
        <Chip label="All" count={total} active={filter.area === "all"} onClick={() => onChange({ area: "all" })} />
        {CAPABILITY_AREAS.filter((a) => areas.has(a.id)).map((a) => (
          <Chip
            key={a.id}
            label={a.label}
            count={counts.get(a.id) ?? 0}
            active={filter.area === a.id}
            onClick={() => onChange({ area: filter.area === a.id ? "all" : a.id })}
          />
        ))}
      </div>
    </div>
  );
}
