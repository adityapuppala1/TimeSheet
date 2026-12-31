import type { HrDepartmentView } from "@timesheet/shared";

/** The departments directly under `parentId`, by name. One whose parent is not shown stands at the top. */
export function levelOf(departments: readonly HrDepartmentView[], parentId: string | null): HrDepartmentView[] {
  const ids = new Set(departments.map((d) => d.id));
  const top = (d: HrDepartmentView) => d.parentId === null || !ids.has(d.parentId);
  return departments.filter((d) => (parentId === null ? top(d) : d.parentId === parentId)).sort((a, b) => a.name.localeCompare(b.name));
}

/** From the top down to `id`. Empty when `id` is not there. */
export function pathTo(departments: readonly HrDepartmentView[], id: string | null): HrDepartmentView[] {
  const path: HrDepartmentView[] = [];
  let next = departments.find((d) => d.id === id);
  while (next && !path.includes(next)) {
    path.unshift(next);
    const parent = next.parentId;
    next = departments.find((d) => d.id === parent);
  }
  return path;
}
