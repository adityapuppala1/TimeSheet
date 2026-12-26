/** Search, status filter and area chips above an access table. Used by "Roles & access" and the platform console. */
import type { ReactNode } from "react";
import { Search, ShieldCheck } from "lucide-react";
import { ACCESS_AREAS } from "@timesheet/shared";
import { cn } from "../../lib/utils";
import { Input } from "../ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";

export interface AccessFiltersProps<S extends string> {
  search: string;
  onSearch: (value: string) => void;
  status: S;
  statuses: readonly { value: S; label: string }[];
  onStatus: (value: S) => void;
  area: string;
  onArea: (value: string) => void;
  /** More controls at the end of the first line. */
  children?: ReactNode;
}

export function AccessFilters<S extends string>({ search, onSearch, status, statuses, onStatus, area, onArea, children }: Readonly<AccessFiltersProps<S>>) {
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 basis-56">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input type="search" value={search} onChange={(e) => onSearch(e.target.value)} aria-label="Search modules" placeholder="Search modules" className="min-h-[44px] pl-9" />
        </div>
        <Select value={status} onValueChange={(v) => onStatus(v as S)}>
          <SelectTrigger aria-label="Filter by state" className="min-h-[44px] w-full sm:w-56">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {statuses.map((f) => (
              <SelectItem key={f.value} value={f.value}>
                {f.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {children}
      </div>

      <div role="group" aria-label="Areas" className="flex min-w-0 gap-1.5 overflow-x-auto pb-1 sm:flex-wrap">
        {[{ key: "all", title: "All areas" }, ...ACCESS_AREAS].map((a) => (
          <button
            key={a.key}
            type="button"
            aria-pressed={area === a.key}
            onClick={() => onArea(a.key)}
            className={cn(
              "focus-ring inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm font-medium transition-colors",
              area === a.key ? "border-primary bg-primary/10 text-primary" : "border-border bg-card text-muted-foreground hover:text-foreground"
            )}
          >
            {area === a.key && <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />}
            {a.title}
          </button>
        ))}
      </div>
    </>
  );
}
