/** Pure helpers for the Organisation page (HRMS programme phase 1). */
import { hrOrgTextKey, type HrDepartmentView, type HrUnmatchedText } from "@timesheet/shared";

export interface DepartmentNode {
  department: HrDepartmentView;
  depth: number;
}

const byName = (a: HrDepartmentView, b: HrDepartmentView) => a.name.localeCompare(b.name);

/** The departments as an indented list, parents first. A missing or hidden parent puts the child at the top level. */
export function departmentTree(departments: readonly HrDepartmentView[], showArchived: boolean): DepartmentNode[] {
  const shown = departments.filter((d) => showArchived || !d.archived);
  const ids = new Set(shown.map((d) => d.id));
  const out: DepartmentNode[] = [];
  const seen = new Set<string>();
  const walk = (parentId: string | null, depth: number) => {
    const level = shown.filter((d) => (parentId === null ? d.parentId === null || !ids.has(d.parentId) : d.parentId === parentId)).sort(byName);
    for (const d of level) {
      if (seen.has(d.id)) continue;
      seen.add(d.id);
      out.push({ department: d, depth });
      walk(d.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

/** Departments that may be the parent of `id`: live ones, never itself or anything under it. */
export function parentOptions(departments: readonly HrDepartmentView[], id: string | null): HrDepartmentView[] {
  const blocked = new Set<string>(id ? [id] : []);
  for (let grew = true; grew; ) {
    grew = false;
    for (const d of departments) {
      if (d.parentId && blocked.has(d.parentId) && !blocked.has(d.id)) {
        blocked.add(d.id);
        grew = true;
      }
    }
  }
  return departments.filter((d) => !d.archived && !blocked.has(d.id)).sort(byName);
}

export const unmatchedKey = (u: Pick<HrUnmatchedText, "kind" | "text">) => `${u.kind}:${hrOrgTextKey(u.text)}`;

/** The list from the server, with any newer suggestion (the AI run) laid over the matching text. */
export function mergeSuggestions(unmatched: readonly HrUnmatchedText[], newer: readonly HrUnmatchedText[] | null): HrUnmatchedText[] {
  if (!newer) return [...unmatched];
  const found = new Map(newer.map((u) => [unmatchedKey(u), u.suggestion]));
  return unmatched.map((u) => ({ ...u, suggestion: found.get(unmatchedKey(u)) ?? u.suggestion }));
}

export const peopleCount = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

/** First message per field from a zod result, for showing beside inputs. */
export function fieldErrors(issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of issues) {
    const key = i.path.map(String).join(".");
    out[key] ??= i.message;
  }
  return out;
}
