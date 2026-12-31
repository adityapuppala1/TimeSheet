/** Searching and grouping the history's entries. Pure; tests: tests/unit/phone-timesheet.test.ts. */
const words = (html: unknown) => String(html ?? "").replace(/<[^<>]*>/g, " ");

/** The same things the desktop table's search looks in: the task, the activity and the notes, and the project's name. */
export function searchRows<T extends { taskDescription?: string | null; activityType?: string | null; notes?: string | null; project?: { name?: string | null } | null }>(rows: readonly T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...rows];
  return rows.filter((r) => [words(r.taskDescription), r.activityType, words(r.notes), r.project?.name].join(" ").toLowerCase().includes(q));
}

/** Newest week first; inside a week the newest day first. `weekOf` gives a row's Monday. */
export function groupByWeek<T extends { workDate: string }>(rows: readonly T[], weekOf: (row: T) => string): { key: string; rows: T[] }[] {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const key = weekOf(row);
    map.set(key, [...(map.get(key) ?? []), row]);
  }
  return [...map.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([key, list]) => ({ key, rows: [...list].sort((a, b) => String(b.workDate).localeCompare(String(a.workDate))) }));
}
