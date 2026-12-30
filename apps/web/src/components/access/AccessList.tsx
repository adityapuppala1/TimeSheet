/** The same rows for one column at a time, for phones: a list with switches. */
import { ChevronRight, Info } from "lucide-react";
import type { AccessEntry } from "@timesheet/shared";
import { cn } from "../../lib/utils";
import { Switch } from "../ui/switch";
import { canToggle, type MatrixModule } from "./access-model";
import { cellDescription, type AccessMatrixProps, type useFolds } from "./AccessMatrix";
import { StateChip } from "./AccessCellView";

function Row({ entry, sub, count, open, onFold, props }: Readonly<{ entry: AccessEntry; sub: boolean; count: number; open: boolean; onFold: () => void; props: AccessMatrixProps }>) {
  const column = props.columns[0];
  const cell = props.cellFor(column.key, entry.key);
  const changed = props.changed(column.key, entry.key);
  const description = cellDescription(cell, changed);
  const toggle = canToggle(cell) && !props.disabled && !props.locked?.(entry.key, column.key);
  const slot = props.slot?.(column.key, entry.key);
  return (
    <li className={cn("flex min-w-0 items-center gap-1 border-b border-border py-1 pr-2 last:border-0", sub ? "bg-muted/30 pl-6" : "pl-1", slot !== undefined && "flex-wrap")} data-access-row={entry.key}>
      {!sub && count > 0 && (
        <button type="button" onClick={onFold} aria-expanded={open} aria-label={`${open ? "Hide" : "Show"} the parts of ${entry.title}`} className="focus-ring grid h-[44px] w-[44px] shrink-0 place-items-center rounded-md">
          <ChevronRight className={cn("h-4 w-4 motion-safe:transition-transform", open && "rotate-90")} aria-hidden="true" />
        </button>
      )}
      {!sub && count === 0 && <span aria-hidden="true" className="w-[44px] shrink-0" />}
      <button type="button" onClick={() => props.onDetails(entry.key, column.key)} aria-label={`Details of ${entry.title}`} className="focus-ring flex min-h-[44px] min-w-0 flex-1 items-center gap-1.5 rounded-md text-left">
        <span className="min-w-0">
          <span className={cn("block break-words text-sm", !sub && "font-semibold")}>{entry.title}</span>
          {cell.reason && <span className="block text-xs text-muted-foreground">{cell.reason}</span>}
          {changed && <span className="block text-xs font-medium text-amber-800 dark:text-amber-200">Changed, not saved</span>}
        </span>
        <Info className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      </button>
      <StateChip state={cell.state} changed={changed} className="shrink-0" />
      {/* A label so the whole 44px box presses the switch. */}
      {slot === undefined && (
        <label className={cn("grid h-[44px] w-12 shrink-0 place-items-center", !toggle && "invisible")}>
          <Switch
            checked={cell.state === "on" || cell.state === "partly"}
            disabled={!toggle}
            onCheckedChange={() => props.onToggle(column.key, entry.key, cell.state !== "on")}
            aria-label={`${entry.title} for ${column.label}`}
            aria-description={description}
            data-access-cell={`${column.key}:${entry.key}`}
          />
        </label>
      )}
      {slot && <div className="basis-full pb-1 pl-9">{slot}</div>}
    </li>
  );
}

/** A module's row and, while it is open, the rows of its parts. */
function ModuleBlock({ module, open, onFold, props }: Readonly<{ module: MatrixModule; open: boolean; onFold: () => void; props: AccessMatrixProps }>) {
  return (
    <>
      <Row entry={module.entry} sub={false} count={module.children.length} open={open} onFold={onFold} props={props} />
      {open && module.children.map((child) => <Row key={child.key} entry={child} sub count={0} open={false} onFold={() => {}} props={props} />)}
    </>
  );
}

export function AccessList(props: Readonly<AccessMatrixProps & { folds: ReturnType<typeof useFolds>; narrowed: boolean }>) {
  const { rows, folds, narrowed } = props;
  return (
    <div className="grid min-w-0 gap-3">
      {rows.map(({ area, modules }) => {
        const areaOpen = folds.areaOpen(area.key, narrowed);
        return (
          <section key={area.key} aria-label={area.title} className="overflow-hidden rounded-lg border border-border bg-card">
            <h3>
              <button type="button" onClick={() => folds.toggleArea(area.key)} aria-expanded={areaOpen} className="focus-ring flex min-h-[44px] w-full items-center gap-2 bg-muted/60 px-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                <ChevronRight className={cn("h-3.5 w-3.5 motion-safe:transition-transform", areaOpen && "rotate-90")} aria-hidden="true" />
                {area.title}
                <span className="ml-auto font-normal normal-case">{modules.length === 1 ? "1 module" : `${modules.length} modules`}</span>
              </button>
            </h3>
            {areaOpen && (
              <ul>
                {modules.map((m) => (
                  <ModuleBlock key={m.entry.key} module={m} open={m.forceOpen || folds.moduleOpen(m.entry.key)} onFold={() => folds.toggleModule(m.entry.key)} props={props} />
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}
