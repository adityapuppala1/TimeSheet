/** A pay file split by the browser: person, effective from, then one column per part of the pay. */
import { HR_PAY_LOAD_MAX } from "@timesheet/shared";

export interface PayFile {
  parts: string[];
  rows: Array<{ person: string; effectiveFrom: string; amounts: string[] }>;
}

/** `grid`: the file's rows as text, header first. A sentence when it cannot be used. */
export function readPayGrid(grid: readonly string[][]): PayFile | string {
  const [head, ...body] = grid;
  if (!head || head.length < 3) return "The file needs a person column, an effective from column and at least one pay column.";
  const parts = head.slice(2).map((h) => h.trim());
  if (parts.some((p) => p === "")) return "Name every pay column.";
  if (parts.length > 20) return "Use 20 pay columns or fewer.";
  if (body.length === 0) return "The file has no rows.";
  if (body.length > HR_PAY_LOAD_MAX) return `Load up to ${HR_PAY_LOAD_MAX} people at a time.`;
  return { parts, rows: body.map((r) => ({ person: (r[0] ?? "").trim(), effectiveFrom: (r[1] ?? "").trim(), amounts: parts.map((_, i) => (r[i + 2] ?? "").trim()) })) };
}

