import { ArrowDown, ArrowUp } from "lucide-react";
import type { ReactNode } from "react";
import type { SortDir } from "../../../lib/insight-tables";
import { cn } from "../../../lib/utils";

/** A sortable column header for the compact Insights tables. Click toggles the direction. */
export function SortHeader({
  label,
  active,
  dir,
  onSort,
  align = "left"
}: Readonly<{ label: ReactNode; active: boolean; dir: SortDir; onSort: () => void; align?: "left" | "right" }>) {
  const Icon = dir === "asc" ? ArrowUp : ArrowDown;
  let ariaSort: "ascending" | "descending" | "none" = "none";
  if (active) ariaSort = dir === "asc" ? "ascending" : "descending";
  return (
    <th scope="col" aria-sort={ariaSort} className={cn("px-2 py-1.5 font-medium", align === "right" && "text-right")}>
      <button type="button" onClick={onSort} className={cn("focus-ring inline-flex items-center gap-1 rounded hover:text-foreground", active && "text-foreground")}>
        {label}
        {active && <Icon className="h-3 w-3" aria-hidden="true" />}
      </button>
    </th>
  );
}

/** Next sort state when a header is clicked: same column flips, a new column starts at `firstDir`. */
export function nextSort<K extends string>(cur: { key: K; dir: SortDir }, key: K, firstDir: SortDir = "asc"): { key: K; dir: SortDir } {
  if (cur.key === key) return { key, dir: cur.dir === "asc" ? "desc" : "asc" };
  return { key, dir: firstDir };
}
