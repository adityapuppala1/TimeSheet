/**
 * Attendance → Team filter state, kept in the URL so a filtered view is shareable and Back/Forward
 * walk through filter changes. One state for every Team tab (Who's in, Team calendar, Insights).
 *
 * URL keys (repeatable): dept, mgr, site; and sort, dir, group. Unknown values are ignored, so a
 * hand-edited or stale link degrades to "no filter" rather than an error from the server.
 */
import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router";
import type { TeamFilterParams, TeamGroupKey, TeamListParams, TeamSortKey } from "../services/attendance-api";

export const SORT_OPTIONS: ReadonlyArray<{ value: TeamSortKey; label: string }> = [
  { value: "name", label: "Name" },
  { value: "department", label: "Department" },
  { value: "manager", label: "Manager" },
  { value: "site", label: "Location" },
  { value: "punch", label: "Punch time" },
  { value: "status", label: "Status" }
];

export const GROUP_OPTIONS: ReadonlyArray<{ value: TeamGroupKey; label: string }> = [
  { value: "none", label: "No grouping" },
  { value: "department", label: "Department" },
  { value: "manager", label: "Manager" },
  { value: "site", label: "Location" }
];

const SORTS = new Set<string>(SORT_OPTIONS.map((o) => o.value));
const GROUPS = new Set<string>(GROUP_OPTIONS.map((o) => o.value));
export const MAX_FILTER_VALUES = 50;

export type FilterDimension = "dept" | "mgr" | "site";

export interface TeamFilterState {
  dept: string[];
  mgr: string[];
  site: string[];
  sort: TeamSortKey;
  dir: "asc" | "desc";
  group: TeamGroupKey;
}

/** Read the state from a query string. Pure. */
export function readTeamFilters(params: URLSearchParams): TeamFilterState {
  const list = (key: FilterDimension) => [...new Set(params.getAll(key).map((v) => v.trim()).filter((v) => v.length > 0 && v.length <= 80))].slice(0, MAX_FILTER_VALUES);
  const sort = params.get("sort") ?? "name";
  const group = params.get("group") ?? "none";
  return {
    dept: list("dept"),
    mgr: list("mgr"),
    site: list("site"),
    sort: (SORTS.has(sort) ? sort : "name") as TeamSortKey,
    dir: params.get("dir") === "desc" ? "desc" : "asc",
    group: (GROUPS.has(group) ? group : "none") as TeamGroupKey
  };
}

/** Write the state onto a copy of `base`, leaving every other key (e.g. ?view=) alone. Pure. */
export function writeTeamFilters(base: URLSearchParams, state: TeamFilterState): URLSearchParams {
  const next = new URLSearchParams(base);
  for (const key of ["dept", "mgr", "site", "sort", "dir", "group"]) next.delete(key);
  for (const v of state.dept) next.append("dept", v);
  for (const v of state.mgr) next.append("mgr", v);
  for (const v of state.site) next.append("site", v);
  if (state.sort !== "name") next.set("sort", state.sort);
  if (state.dir !== "asc") next.set("dir", state.dir);
  if (state.group !== "none") next.set("group", state.group);
  return next;
}

/** The server's filter params, omitting empty lists so the request stays as it was. Pure. */
export function toFilterParams(state: TeamFilterState): TeamFilterParams {
  return {
    ...(state.dept.length ? { departments: state.dept } : {}),
    ...(state.mgr.length ? { managerIds: state.mgr } : {}),
    ...(state.site.length ? { siteIds: state.site } : {})
  };
}

export function toListParams(state: TeamFilterState): TeamListParams {
  return { sort: state.sort, dir: state.dir, group: state.group };
}

export function activeFilterCount(state: TeamFilterState): number {
  return state.dept.length + state.mgr.length + state.site.length;
}

export function useTeamFilters() {
  const [params, setParams] = useSearchParams();
  const state = useMemo(() => readTeamFilters(params), [params]);
  const update = useCallback(
    (patch: Partial<TeamFilterState>) => setParams((prev) => writeTeamFilters(prev, { ...readTeamFilters(prev), ...patch })),
    [setParams]
  );
  const clearFilters = useCallback(() => update({ dept: [], mgr: [], site: [] }), [update]);
  const filterParams = useMemo(() => toFilterParams(state), [state]);
  const listParams = useMemo(() => toListParams(state), [state]);
  return { state, update, clearFilters, filterParams, listParams, active: activeFilterCount(state) };
}

export type TeamFiltersApi = ReturnType<typeof useTeamFilters>;

const NONE = "__none__";

/** The group a row falls into, with the server's keys (attendance-team-filters.service.ts#groupOf). Pure. */
export function groupKeyOf(
  group: TeamGroupKey,
  facts: { department?: string | null; manager?: { id: string; name: string } | null; site?: { id: string; name: string } | null }
): { key: string; label: string } {
  const dept = facts.department?.trim();
  if (group === "department") return dept ? { key: dept.toLowerCase(), label: dept } : { key: NONE, label: "No department" };
  if (group === "manager") return facts.manager ? { key: facts.manager.id, label: facts.manager.name } : { key: NONE, label: "No manager" };
  if (group === "site") return facts.site ? { key: facts.site.id, label: facts.site.name } : { key: NONE, label: "No site" };
  return { key: "all", label: "Everyone" };
}

/** Consecutive runs of rows that share a group (the server sorts by group first). Pure. */
export function runsByGroup<T>(rows: readonly T[], group: TeamGroupKey, factsOf: (row: T) => Parameters<typeof groupKeyOf>[1]): Array<{ key: string; label: string; rows: T[] }> {
  if (group === "none") return [{ key: "all", label: "Everyone", rows: [...rows] }];
  const out: Array<{ key: string; label: string; rows: T[] }> = [];
  for (const row of rows) {
    const g = groupKeyOf(group, factsOf(row));
    const last = out[out.length - 1];
    if (last && last.key === g.key) last.rows.push(row);
    else out.push({ ...g, rows: [row] });
  }
  return out;
}
