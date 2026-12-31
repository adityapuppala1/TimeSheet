/**
 * One row of a DataTable as a card in the phone design: what it is on top, the rest in pairs below, its buttons last. Which cell goes where
 * is read from the columns; a column says otherwise with `meta: { phone: "title" | "acts" | "hide" }`.
 */
import { flexRender, type Cell } from "@tanstack/react-table";
import { ChevronRight } from "lucide-react";
import type { KeyboardEvent, ReactNode } from "react";

interface Meta {
  cardLabel?: boolean;
  phone?: "title" | "acts" | "hide";
  label?: string;
}
type Place = "mark" | "title" | "acts" | "pair" | "hide";
type AnyCell = Cell<any, unknown>;

const metaOf = (cell: AnyCell) => (cell.column.columnDef.meta ?? {}) as Meta;
const headOf = (cell: AnyCell) => {
  const { header } = cell.column.columnDef;
  return typeof header === "string" ? header.trim() : null;
};

/** `named`: the row has its title already. */
export function placeOf(cell: { id: string; head: string | null; meta: Meta }, named: boolean): Place {
  if (cell.meta.phone) return cell.meta.phone;
  if (cell.meta.cardLabel === false || cell.id === "select") return "mark";
  // The number of a row says nothing on a card.
  if (cell.head !== null && /^(s\.? ?no\.?|#)$/i.test(cell.head)) return "hide";
  if (cell.head === "" || /^actions?$/i.test(cell.id)) return "acts";
  return named ? "pair" : "title";
}

function sort(cells: AnyCell[]): Record<Place, AnyCell[]> {
  const out: Record<Place, AnyCell[]> = { mark: [], title: [], acts: [], pair: [], hide: [] };
  let named = cells.some((c) => metaOf(c).phone === "title");
  for (const cell of cells) {
    const place = placeOf({ id: cell.column.id, head: headOf(cell), meta: metaOf(cell) }, named);
    named ||= place === "title";
    out[place].push(cell);
  }
  return out;
}

const draw = (cell: AnyCell): ReactNode => flexRender(cell.column.columnDef.cell, cell.getContext());

function press(open: () => void) {
  return (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    open();
  };
}

/** `label` gives the heading of a column that is not plain text. */
export function RecordCard({ cells, label, onOpen }: Readonly<{ cells: AnyCell[]; label: (cell: AnyCell) => ReactNode; onOpen?: () => void }>) {
  const { mark, title, acts, pair } = sort(cells);
  const opens = onOpen ? { role: "button", tabIndex: 0, onClick: onOpen, onKeyDown: press(onOpen) } : {};
  return (
    <div className="phone-record focus-ring" {...opens}>
      <div className="phone-record-head">
        {mark.map((c) => <span key={c.id}>{draw(c)}</span>)}
        <div className="phone-record-title">{title.map((c) => <div key={c.id}>{draw(c)}</div>)}</div>
        {onOpen && <ChevronRight aria-hidden="true" className="size-4.5 shrink-0 text-muted-foreground" />}
      </div>
      {pair.length > 0 && (
        <dl className="phone-record-pairs">
          {pair.map((c) => (
            <div key={c.id}>
              <dt>{metaOf(c).label ?? headOf(c) ?? label(c)}</dt>
              <dd>{draw(c)}</dd>
            </div>
          ))}
        </dl>
      )}
      {acts.length > 0 && <div className="phone-record-acts">{acts.map((c) => <div key={c.id}>{draw(c)}</div>)}</div>}
    </div>
  );
}
