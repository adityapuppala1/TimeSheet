/**
 * WHAT: the pure part of the access screens: the rows of the matrix, what differs between two sets of choices, and the
 * moves the screen offers (copy a role, back to standard, carry staged changes over somebody else's save).
 * WHY no React here: these are the rules a wrong click would get wrong, so they are tested directly.
 */
import { ACCESS_AREAS, ACCESS_CATALOGUE, accessChildren, accessEntry, accessTitle, type AccessArea, type AccessCell, type AccessEntry, type RoleModuleDenies, type RoleName } from "@timesheet/shared";

/** The column order of the screen: the locked one first, then by how much a role can do. */
export const ACCESS_COLUMN_ROLES: readonly RoleName[] = ["SUPER_ADMIN", "ADMIN", "HR_ADMIN", "HR", "RECRUITER", "MANAGER", "TEAM_LEAD", "EMPLOYEE"];

export const ACCESS_MODULES: readonly AccessEntry[] = ACCESS_CATALOGUE.filter((e) => e.parent === null);

export type StatusFilter = "all" | "changed" | "off" | "unavailable" | "unsaved";
export const STATUS_FILTERS: ReadonlyArray<{ value: StatusFilter; label: string }> = [
  { value: "all", label: "All modules" },
  { value: "changed", label: "Changed from standard" },
  { value: "off", label: "Switched off for a role" },
  { value: "unavailable", label: "Not in plan or turned off" },
  { value: "unsaved", label: "Unsaved changes" }
];

export interface MatrixModule {
  entry: AccessEntry;
  /** The sub-modules to show when the module is open. */
  children: readonly AccessEntry[];
  /** A search or filter matched a sub-module, so the module opens by itself. */
  forceOpen: boolean;
}
export interface MatrixArea {
  area: AccessArea;
  modules: MatrixModule[];
}

export interface RowFilter {
  search: string;
  area: string;
  status: StatusFilter;
}

export interface RowFacts {
  /** Is a choice stored (or staged) against this key, for any of the shown columns? */
  changed: (key: string) => boolean;
  off: (key: string) => boolean;
  unavailable: (key: string) => boolean;
  unsaved: (key: string) => boolean;
}

const matchesText = (entry: AccessEntry, query: string) => `${entry.title} ${entry.summary}`.toLowerCase().includes(query);

function matchesStatus(key: string, status: StatusFilter, facts: RowFacts): boolean {
  return status === "all" || facts[status](key);
}

function moduleRow(entry: AccessEntry, filter: RowFilter, facts: RowFacts): MatrixModule | null {
  const query = filter.search.trim().toLowerCase();
  const all = accessChildren(entry.key);
  const narrowed = query !== "" || filter.status !== "all";
  if (!narrowed) return { entry, children: all, forceOpen: false };
  const ownText = query === "" || matchesText(entry, query);
  const hits = all.filter((c) => (ownText || matchesText(c, query)) && matchesStatus(c.key, filter.status, facts));
  const self = ownText && matchesStatus(entry.key, filter.status, facts);
  if (!self && hits.length === 0) return null;
  return { entry, children: hits.length > 0 ? hits : all, forceOpen: hits.length > 0 };
}

export function matrixRows(filter: RowFilter, facts: RowFacts): MatrixArea[] {
  return ACCESS_AREAS.filter((area) => filter.area === "all" || area.key === filter.area)
    .map((area) => ({
      area,
      modules: ACCESS_MODULES.filter((m) => m.area === area.key)
        .map((m) => moduleRow(m, filter, facts))
        .filter((m): m is MatrixModule => m !== null)
    }))
    .filter((group) => group.modules.length > 0);
}

export interface DenyChange {
  key: string;
  role: RoleName;
  /** true = the choice to switch it off was taken back. */
  on: boolean;
}

/** What has to happen to `from` to make it `to`. */
export function diffDenies(from: RoleModuleDenies, to: RoleModuleDenies): DenyChange[] {
  const keys = new Set([...Object.keys(from), ...Object.keys(to)]);
  return [...keys].flatMap((key) => {
    const before = from[key] ?? [];
    const after = to[key] ?? [];
    return [
      ...after.filter((role) => !before.includes(role)).map((role) => ({ key, role, on: false })),
      ...before.filter((role) => !after.includes(role)).map((role) => ({ key, role, on: true }))
    ];
  });
}

/** The staged changes, put on top of what somebody else saved in the meantime. */
export function replayChanges(base: RoleModuleDenies, changes: readonly DenyChange[]): RoleModuleDenies {
  const next: Record<string, Set<RoleName>> = Object.fromEntries(Object.entries(base).map(([key, roles]) => [key, new Set(roles)]));
  for (const change of changes) {
    const roles = (next[change.key] ??= new Set());
    if (change.on) roles.delete(change.role);
    else roles.add(change.role);
  }
  return Object.fromEntries(Object.entries(next).filter(([, roles]) => roles.size > 0).map(([key, roles]) => [key, [...roles]]));
}

/** Nothing switched off for `role` any more; without a role, for anybody. */
export function backToStandard(denies: RoleModuleDenies, role?: RoleName): RoleModuleDenies {
  if (!role) return {};
  return replayChanges(denies, Object.keys(denies).map((key) => ({ key, role, on: true })));
}

/** `to` gets the same choices as `from`, where the module can be offered to `to` at all. */
export function copyRole(denies: RoleModuleDenies, from: RoleName, to: RoleName): RoleModuleDenies {
  const chosen = Object.keys(denies).filter((key) => denies[key].includes(from) && accessEntry(key)?.roles.includes(to));
  return replayChanges(backToStandard(denies, to), chosen.map((key) => ({ key, role: to, on: false })));
}

export const hasChoices = (denies: RoleModuleDenies, role: RoleName): boolean => Object.values(denies).some((roles) => roles.includes(role));

/** Whether a press on this cell does anything: the others only explain themselves. */
export const canToggle = (cell: AccessCell): boolean => cell.state === "on" || cell.state === "off" || cell.state === "partly";
/** A press on "on" switches off; on "off" or "some" it switches everything on. */
export const turnsOn = (cell: AccessCell): boolean => cell.state !== "on";

export const titles = (keys: readonly string[]): string => keys.map(accessTitle).join(", ");
