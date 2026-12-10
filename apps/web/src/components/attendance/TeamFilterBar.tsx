/**
 * Attendance → Team filter bar: Department, Manager and Location multi-selects (searchable, with
 * counts, select all / clear), active filters as removable chips with "Clear all", and Sort and
 * Group-by controls. State lives in the URL (lib/team-filters.ts), so every Team tab shares it and
 * Back/Forward walk through it.
 *
 * Options come from GET /attendance/team/filter-options, which only lists what the caller's own scope
 * holds. The server applies the filters too, ANDed onto the scope; this bar is a convenience.
 *
 * Phones (< 640px): the three dropdowns and the sort/group controls collapse into one
 * "Filters (n)" button that opens a bottom sheet; the chips stay visible above the list.
 */
import { useQuery } from "@tanstack/react-query";
import { ArrowDownAZ, ArrowUpZA, Check, ChevronDown, SlidersHorizontal, X } from "lucide-react";
import { useMemo, useState } from "react";
import { GROUP_OPTIONS, MAX_FILTER_VALUES, SORT_OPTIONS, type FilterDimension, type TeamFiltersApi } from "../../lib/team-filters";
import { useMediaQuery } from "../../lib/use-media-query";
import { cn } from "../../lib/utils";
import { attendanceTeamApi, type FilterOption, type TeamGroupKey, type TeamSortKey } from "../../services/attendance-api";
import { Button } from "../ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "../ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../ui/sheet";

const DIMENSIONS: ReadonlyArray<{ key: FilterDimension; label: string; plural: string; options: "departments" | "managers" | "sites" }> = [
  { key: "dept", label: "Department", plural: "departments", options: "departments" },
  { key: "mgr", label: "Manager", plural: "managers", options: "managers" },
  { key: "site", label: "Location", plural: "locations", options: "sites" }
];

export function useTeamFilterOptions() {
  return useQuery({ queryKey: ["attendance", "team", "filter-options"], queryFn: attendanceTeamApi.filterOptions, staleTime: 5 * 60_000 });
}

/** Options with the URL's values that the server no longer lists kept visible (count 0), so a chip can always be removed. */
function withSelected(options: readonly FilterOption[], selected: readonly string[]): FilterOption[] {
  const known = new Set(options.map((o) => o.value));
  return [...options, ...selected.filter((v) => !known.has(v)).map((v) => ({ value: v, label: v, count: 0 }))];
}

export function TeamFilterBar({ filters, showSort = true, showGroup = true, sortKeys }: Readonly<{
  filters: TeamFiltersApi;
  showSort?: boolean;
  showGroup?: boolean;
  /** The sort keys that mean something on this tab (the calendar has no punch time or status). */
  sortKeys?: readonly TeamSortKey[];
}>) {
  const options = useTeamFilterOptions();
  const phone = !useMediaQuery("(min-width: 640px)");
  const [sheetOpen, setSheetOpen] = useState(false);
  const { state, update, clearFilters, active } = filters;

  const optionsFor = (dim: (typeof DIMENSIONS)[number]) => withSelected(options.data?.[dim.options] ?? [], state[dim.key]);
  const labelOf = (dim: (typeof DIMENSIONS)[number], value: string) => optionsFor(dim).find((o) => o.value === value)?.label ?? value;

  const controls = (
    <>
      {DIMENSIONS.map((dim) => (
        <MultiSelect
          key={dim.key}
          label={dim.label}
          plural={dim.plural}
          options={optionsFor(dim)}
          selected={state[dim.key]}
          loading={options.isLoading}
          onChange={(values) => update({ [dim.key]: values })}
          fullWidth={phone}
        />
      ))}
      {showSort && <SortControl sort={state.sort} dir={state.dir} keys={sortKeys} onChange={(sort, dir) => update({ sort, dir })} fullWidth={phone} />}
      {showGroup && (
        <Select value={state.group} onValueChange={(v) => update({ group: v as TeamGroupKey })}>
          <SelectTrigger className={cn(phone ? "w-full" : "w-48")} aria-label="Group by">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {GROUP_OPTIONS.map((o) => (
              <SelectItem key={o.value} value={o.value}>{o.value === "none" ? o.label : `Group: ${o.label}`}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </>
  );

  const chips = DIMENSIONS.flatMap((dim) => state[dim.key].map((value) => ({ dim, value, label: labelOf(dim, value) })));

  return (
    <div className="grid min-w-0 gap-2" data-testid="team-filter-bar">
      {phone ? (
        <>
          <Button variant="outline" className="w-full justify-center" onClick={() => setSheetOpen(true)} aria-haspopup="dialog">
            <SlidersHorizontal aria-hidden="true" />
            Filters{active > 0 ? ` (${active})` : ""}
          </Button>
          <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
            <SheetContent side="bottom" className="max-h-[85vh] overflow-y-auto">
              <SheetHeader>
                <SheetTitle>Filters</SheetTitle>
                <SheetDescription>Narrow the team by department, manager or location. Applies to every Team view.</SheetDescription>
              </SheetHeader>
              <div className="grid gap-2 py-3">{controls}</div>
              <div className="flex gap-2">
                <Button variant="outline" className="flex-1" disabled={active === 0} onClick={clearFilters}>Clear all</Button>
                <Button className="flex-1" onClick={() => setSheetOpen(false)}>Done</Button>
              </div>
            </SheetContent>
          </Sheet>
        </>
      ) : (
        <div className="flex min-w-0 flex-wrap items-center gap-2">{controls}</div>
      )}

      {chips.length > 0 && (
        <ul className="flex min-w-0 flex-wrap items-center gap-1.5" aria-label="Active filters">
          {chips.map(({ dim, value, label }) => (
            <li key={`${dim.key}:${value}`}>
              <span className="inline-flex max-w-[16rem] items-center gap-1 rounded-full border border-border bg-muted/60 py-0.5 pl-2.5 pr-1 text-xs">
                <span className="text-muted-foreground">{dim.label}:</span>
                <span className="truncate font-medium">{label}</span>
                <button
                  type="button"
                  className="focus-ring grid h-6 w-6 place-items-center rounded-full hover:bg-muted"
                  aria-label={`Remove ${dim.label} filter ${label}`}
                  onClick={() => update({ [dim.key]: state[dim.key].filter((v) => v !== value) })}
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </span>
            </li>
          ))}
          <li>
            <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={clearFilters}>Clear all</Button>
          </li>
        </ul>
      )}
    </div>
  );
}

function MultiSelect({ label, plural, options, selected, loading, onChange, fullWidth }: Readonly<{
  label: string;
  plural: string;
  options: readonly FilterOption[];
  selected: readonly string[];
  loading: boolean;
  onChange: (values: string[]) => void;
  fullWidth: boolean;
}>) {
  const [open, setOpen] = useState(false);
  const chosen = useMemo(() => new Set(selected), [selected]);
  const toggle = (value: string) => onChange(chosen.has(value) ? selected.filter((v) => v !== value) : [...selected, value].slice(0, MAX_FILTER_VALUES));
  let summary = `${selected.length} selected`;
  if (selected.length === 0) summary = `All ${plural}`;
  else if (selected.length === 1) summary = options.find((o) => o.value === selected[0])?.label ?? "1 selected";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          className={cn("justify-between gap-2 font-normal", fullWidth ? "w-full" : "w-56", selected.length > 0 && "border-primary")}
          aria-label={`${label}: ${summary}`}
        >
          <span className="min-w-0 truncate">
            <span className="text-muted-foreground">{label}: </span>
            {summary}
          </span>
          <ChevronDown className="opacity-60" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-0" align="start">
        <Command>
          <CommandInput placeholder={`Search ${plural}`} aria-label={`Search ${plural}`} />
          <div className="flex items-center justify-between border-b border-border px-2 py-1">
            <Button variant="ghost" size="sm" className="h-7 text-xs" disabled={loading || options.length === 0} onClick={() => onChange(options.map((o) => o.value).slice(0, MAX_FILTER_VALUES))}>
              Select all
            </Button>
            <Button variant="ghost" size="sm" className="h-7 text-xs" disabled={selected.length === 0} onClick={() => onChange([])}>
              Clear
            </Button>
          </div>
          <CommandList>
            <CommandEmpty>{loading ? "Loading…" : `No ${plural} match.`}</CommandEmpty>
            <CommandGroup>
              {options.map((o) => {
                const on = chosen.has(o.value);
                return (
                  <CommandItem key={o.value} value={`${o.label} ${o.value}`} onSelect={() => toggle(o.value)} data-checked={on}>
                    <span className={cn("grid h-4 w-4 shrink-0 place-items-center rounded-sm border", on ? "border-primary bg-primary text-primary-foreground" : "border-border")} aria-hidden="true">
                      {on && <Check className="h-3 w-3" />}
                    </span>
                    <span className={cn("min-w-0 flex-1 truncate", o.value.startsWith("__") && "italic text-muted-foreground")}>{o.label}</span>
                    <span className="text-xs tabular-nums text-muted-foreground">{o.count}</span>
                    <span className="sr-only">{on ? ", selected" : ""}</span>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function SortControl({ sort, dir, keys, onChange, fullWidth }: Readonly<{
  sort: TeamSortKey;
  dir: "asc" | "desc";
  keys?: readonly TeamSortKey[];
  onChange: (sort: TeamSortKey, dir: "asc" | "desc") => void;
  fullWidth: boolean;
}>) {
  const available = SORT_OPTIONS.filter((o) => !keys || keys.includes(o.value));
  const current = available.some((o) => o.value === sort) ? sort : "name";
  return (
    <div className={cn("flex items-center gap-1", fullWidth && "w-full")}>
      <Select value={current} onValueChange={(v) => onChange(v as TeamSortKey, dir)}>
        <SelectTrigger className={cn(fullWidth ? "flex-1" : "w-40")} aria-label="Sort by">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {available.map((o) => (
            <SelectItem key={o.value} value={o.value}>Sort: {o.label}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button
        variant="outline"
        size="icon"
        onClick={() => onChange(current, dir === "asc" ? "desc" : "asc")}
        aria-label={dir === "asc" ? "Sorted ascending. Switch to descending" : "Sorted descending. Switch to ascending"}
        title={dir === "asc" ? "Ascending" : "Descending"}
      >
        {dir === "asc" ? <ArrowDownAZ aria-hidden="true" /> : <ArrowUpZA aria-hidden="true" />}
      </Button>
    </div>
  );
}
