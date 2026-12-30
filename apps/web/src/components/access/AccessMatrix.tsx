/**
 * WHAT: the module-by-column matrix: areas, modules, folding sub-modules, one cell per column.
 * WHY the columns are passed in: Workspace settings uses roles, the platform console uses plan tiers. It knows nothing
 * about either: it draws `cellFor` and reports presses.
 * WHY one table that scrolls inside itself: the column headings and the module names stay put while 138 rows move, and
 * the page never scrolls sideways.
 */
import { ChevronRight, Info } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { AccessCell, AccessEntry } from "@timesheet/shared";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { canToggle, turnsOn, type MatrixArea, type MatrixModule } from "./access-model";
import { STATE_LOOK, StateChip } from "./AccessCellView";

export interface MatrixColumn {
  key: string;
  label: string;
  /** The heading: a menu, or plain text when left out. */
  header?: ReactNode;
}

export interface AccessMatrixProps {
  columns: readonly MatrixColumn[];
  rows: readonly MatrixArea[];
  cellFor: (column: string, key: string) => AccessCell;
  changed: (column: string, key: string) => boolean;
  onToggle: (column: string, key: string, on: boolean) => void;
  /** A press on a cell that can't change, or on a module's name. */
  onDetails: (key: string, column?: string) => void;
  disabled?: boolean;
  caption: string;
  /** Rows that never change here, whatever their state. A press opens the details. */
  locked?: (key: string, column: string) => boolean;
  /** Another control in place of the cell's switch, or undefined to keep it. */
  slot?: (column: string, key: string) => ReactNode;
  /** Tailwind width the table never gets narrower than. */
  minWidth?: string;
}

/** Which folds are open. Areas start open (but the ones that never change), modules start folded. */
export function useFolds(closed: readonly string[] = ["always"]) {
  const [closedAreas, setClosedAreas] = useState<ReadonlySet<string>>(() => new Set(closed));
  const [openModules, setOpenModules] = useState<ReadonlySet<string>>(() => new Set());
  const flip = (set: ReadonlySet<string>, key: string) => {
    const next = new Set(set);
    if (!next.delete(key)) next.add(key);
    return next;
  };
  return {
    areaOpen: (key: string, narrowed: boolean) => narrowed || !closedAreas.has(key),
    moduleOpen: (key: string) => openModules.has(key),
    toggleArea: (key: string) => setClosedAreas((s) => flip(s, key)),
    toggleModule: (key: string) => setOpenModules((s) => flip(s, key))
  };
}

export function cellDescription(cell: AccessCell, changed: boolean): string {
  const parts = [STATE_LOOK[cell.state].long, cell.reason, changed ? "Changed, not saved." : null];
  return parts.filter(Boolean).join(". ").replace(/\.\./g, ".");
}

function ariaChecked(cell: AccessCell): boolean | "mixed" {
  if (cell.state === "partly") return "mixed";
  return cell.state === "on" || cell.state === "always_on";
}

function MatrixCell({ entry, column, props }: Readonly<{ entry: AccessEntry; column: MatrixColumn; props: AccessMatrixProps }>) {
  const cell = props.cellFor(column.key, entry.key);
  const changed = props.changed(column.key, entry.key);
  const open = canToggle(cell) && !props.disabled && !props.locked?.(entry.key, column.key);
  const description = cellDescription(cell, changed);
  const slot = props.slot?.(column.key, entry.key);
  if (slot !== undefined) return <td className="p-1 text-center">{slot}</td>;
  const press = () => (open ? props.onToggle(column.key, entry.key, turnsOn(cell)) : props.onDetails(entry.key, column.key));
  return (
    <td className="p-0.5 text-center">
      <button
        type="button"
        role="checkbox"
        aria-checked={ariaChecked(cell)}
        aria-disabled={!open || undefined}
        aria-label={`${entry.title} for ${column.label}`}
        aria-description={description}
        title={`${entry.title} for ${column.label}: ${description}`}
        data-access-cell={`${column.key}:${entry.key}`}
        onClick={press}
        className={cn("focus-ring inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-md transition", open ? "hover:bg-muted" : "cursor-help")}
      >
        <StateChip state={cell.state} changed={changed} />
      </button>
    </td>
  );
}

function ModuleRow({ entry, sub, count, open, onFold, props }: Readonly<{ entry: AccessEntry; sub: boolean; count: number; open: boolean; onFold: () => void; props: AccessMatrixProps }>) {
  return (
    <tr className={cn("border-b border-border", sub && "bg-muted/20")} data-access-row={entry.key}>
      <th scope="row" className={cn("sticky left-0 z-10 border-r border-border py-1 pr-1 text-left font-normal", sub ? "bg-muted pl-8" : "bg-card pl-1")}>
        <div className="flex min-w-0 items-center gap-1">
          {!sub && count > 0 && (
            <button type="button" onClick={onFold} aria-expanded={open} aria-label={`${open ? "Hide" : "Show"} the parts of ${entry.title}`} className="focus-ring grid h-[44px] w-[44px] shrink-0 place-items-center rounded-md hover:bg-muted">
              <ChevronRight className={cn("h-4 w-4 motion-safe:transition-transform", open && "rotate-90")} aria-hidden="true" />
            </button>
          )}
          {!sub && count === 0 && <span aria-hidden="true" className="w-[44px] shrink-0" />}
          <span className="min-w-0 flex-1 py-1">
            <span className={cn("block text-sm", !sub && "font-semibold")}>{entry.title}</span>
            {!sub && count > 0 && <span className="block text-xs text-muted-foreground">{`${count} parts`}</span>}
          </span>
          <button type="button" onClick={() => props.onDetails(entry.key)} aria-label={`Details of ${entry.title}`} className="focus-ring grid h-[44px] w-[44px] shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground">
            <Info className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </th>
      {props.columns.map((column) => (
        <MatrixCell key={column.key} entry={entry} column={column} props={props} />
      ))}
    </tr>
  );
}

/** A module's row and, while it is open, the rows of its parts. */
function ModuleBlock({ module, open, onFold, props }: Readonly<{ module: MatrixModule; open: boolean; onFold: () => void; props: AccessMatrixProps }>) {
  return (
    <>
      <ModuleRow entry={module.entry} sub={false} count={module.children.length} open={open} onFold={onFold} props={props} />
      {open && module.children.map((child) => <ModuleRow key={child.key} entry={child} sub count={0} open={false} onFold={() => {}} props={props} />)}
    </>
  );
}

export function AccessMatrix(props: Readonly<AccessMatrixProps & { folds: ReturnType<typeof useFolds>; narrowed: boolean }>) {
  const { columns, rows, folds, narrowed } = props;
  return (
    <div className="max-h-[70dvh] overflow-auto rounded-lg border border-border">
      <table className={cn("w-full table-fixed border-separate border-spacing-0 text-sm [&_td]:border-b [&_td]:border-border [&_th]:border-b [&_th]:border-border", props.minWidth ?? "min-w-[52rem]")}>
        <caption className="sr-only">{props.caption}</caption>
        <colgroup>
          <col className="w-72" />
          {columns.map((c) => (
            <col key={c.key} />
          ))}
        </colgroup>
        <thead>
          <tr>
            <th scope="col" className="sticky left-0 top-0 z-30 border-r border-border bg-muted px-3 py-2 text-left align-bottom font-semibold">
              Module
            </th>
            {columns.map((column) => (
              <th key={column.key} scope="col" className="sticky top-0 z-20 bg-muted px-0.5 py-1 text-center align-bottom text-xs font-semibold">
                {column.header ?? <span className="grid min-h-[44px] place-items-center">{column.label}</span>}
              </th>
            ))}
          </tr>
        </thead>
        {rows.map(({ area, modules }) => {
          const areaOpen = folds.areaOpen(area.key, narrowed);
          return (
            <tbody key={area.key}>
              <tr>
                <th scope="colgroup" colSpan={columns.length + 1} className="bg-muted/60 p-0 text-left">
                  <button type="button" onClick={() => folds.toggleArea(area.key)} aria-expanded={areaOpen} className="focus-ring sticky left-0 flex min-h-[44px] items-center gap-2 px-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground">
                    <ChevronRight className={cn("h-3.5 w-3.5 motion-safe:transition-transform", areaOpen && "rotate-90")} aria-hidden="true" />
                    {area.title}
                    <Badge variant="muted" className="font-normal normal-case">
                      {modules.length === 1 ? "1 module" : `${modules.length} modules`}
                    </Badge>
                  </button>
                </th>
              </tr>
              {areaOpen &&
                modules.map((m) => (
                  <ModuleBlock key={m.entry.key} module={m} open={m.forceOpen || folds.moduleOpen(m.entry.key)} onFold={() => folds.toggleModule(m.entry.key)} props={props} />
                ))}
            </tbody>
          );
        })}
      </table>
    </div>
  );
}
