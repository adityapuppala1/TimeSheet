/** The timeline as a list: what is shown, in which group, and where each bar lies in the whole span. */
import type { PlanItemRow } from "../../../services/api";

export interface Group {
  id: string;
  name: string;
  items: PlanItemRow[];
}

export function byProject(items: readonly PlanItemRow[]): Group[] {
  const groups = new Map<string, Group>();
  for (const item of items) {
    const id = item.project?.id ?? "none";
    const group = groups.get(id) ?? { id, name: item.project?.name ?? "No project", items: [] };
    group.items.push(item);
    groups.set(id, group);
  }
  return [...groups.values()];
}

export function barAt(item: { resolvedStart: string; resolvedEnd: string }, start: string, end: string): { left: number; width: number } {
  const day = (iso: string) => Date.parse(iso.slice(0, 10)) / 86_400_000;
  const all = day(end) - day(start) + 1;
  const width = Math.min(100, Math.max(2, ((day(item.resolvedEnd) - day(item.resolvedStart) + 1) / all) * 100));
  const left = Math.min(100 - width, Math.max(0, ((day(item.resolvedStart) - day(start)) / all) * 100));
  return { left, width };
}
