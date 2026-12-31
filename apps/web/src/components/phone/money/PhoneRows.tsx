/**
 * A wide table in the phone design: one card a row, with everything of the row in it. A long row shows its main figure and opens to the
 * full breakdown; "Compare columns" puts the table back, in a box of its own that is pushed sideways.
 */
import { ChevronDown } from "lucide-react";
import { useState, type ReactNode } from "react";
import "./money.css";

export interface PhoneColumn<T> {
  head: string;
  right?: boolean;
  /** The figure that stays in sight when the row is closed. Without one it is the last. */
  lead?: boolean;
  /** Stays in sight as well, beside the main figure: a state that says whether the figure counts. */
  pin?: boolean;
  cell: (row: T) => ReactNode;
}

/** So many figures stand open; more of them are folded. */
const SHORT = 3;

export function Fold({ summary, startOpen = false, children }: Readonly<{ summary: ReactNode; startOpen?: boolean; children: ReactNode }>) {
  // As it was at first: a later change must not open or close what the person set.
  const [open] = useState(startOpen);
  return (
    <details className="mn-fold" open={open || undefined}>
      <summary className="focus-ring">
        {summary}
        <ChevronDown aria-hidden="true" />
      </summary>
      <div className="mn-fold-body">{children}</div>
    </details>
  );
}

function Pairs<T>({ columns, row }: Readonly<{ columns: ReadonlyArray<PhoneColumn<T>>; row: T }>) {
  if (columns.length === 0) return null;
  return (
    <dl className="mn-pairs">
      {columns.map((c) => (
        <div key={c.head}>
          <dt>{c.head}</dt>
          <dd>{c.cell(row)}</dd>
        </div>
      ))}
    </dl>
  );
}

function split<T>(columns: ReadonlyArray<PhoneColumn<T>>, all: boolean) {
  const [title, ...others] = columns;
  const figures = others.filter((c) => c.head !== "");
  const acts = others.filter((c) => c.head === "");
  const comparable = !all && figures.length >= 2;
  if (all || figures.length <= SHORT) return { title, acts, comparable, open: figures, lead: undefined, folded: [] };
  const lead = figures.find((c) => c.lead) ?? figures.at(-1)!;
  return { title, acts, comparable, open: figures.filter((c) => c.pin && c !== lead), lead, folded: figures.filter((c) => c !== lead && !c.pin) };
}

/** The main figure is the line that opens the rest. */
function Breakdown<T>({ lead, folded, row }: Readonly<{ lead: PhoneColumn<T>; folded: ReadonlyArray<PhoneColumn<T>>; row: T }>) {
  return (
    <Fold
      summary={
        <span className="mn-lead">
          <span>{lead.head}</span> <strong>{lead.cell(row)}</strong>
        </span>
      }
    >
      <Pairs columns={folded} row={row} />
    </Fold>
  );
}

function Wide<T>({ label, columns, rows, keyOf }: Readonly<{ label: string; columns: ReadonlyArray<PhoneColumn<T>>; rows: readonly T[]; keyOf: (row: T) => string }>) {
  return (
    <div className="mn-wide focus-ring" tabIndex={0} role="group" aria-label={`${label}, scrolls sideways`} data-no-pull>
      <table aria-label={label}>
        <thead>
          <tr>
            {columns.map((c) => <th key={c.head} scope="col" data-right={c.right ? "" : undefined}>{c.head || <span className="sr-only">Actions</span>}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={keyOf(row)}>
              {columns.map((c) => <td key={c.head} data-right={c.right ? "" : undefined}>{c.cell(row)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface Props<T> {
  label: string;
  columns: ReadonlyArray<PhoneColumn<T>>;
  rows: readonly T[];
  keyOf: (row: T) => string;
  dim?: (row: T) => boolean;
  strong?: (row: T) => boolean;
  /** Nothing is folded: rows with fields to fill in. */
  all?: boolean;
  /** In place of the plain table behind "Compare columns". */
  wide?: ReactNode;
}

export function PhoneRows<T>({ label, columns, rows, keyOf, dim, strong, all = false, wide }: Readonly<Props<T>>) {
  const [compare, setCompare] = useState(false);
  const { title, acts, comparable, open, lead, folded } = split(columns, all);
  if (!title) return null;
  return (
    <div className="mn-rows">
      {comparable && (
        <button type="button" className="mn-switch focus-ring" aria-pressed={compare} onClick={() => setCompare(!compare)}>
          {compare ? "Show as rows" : "Compare columns"}
        </button>
      )}
      {compare && (wide ?? <Wide label={label} columns={columns} rows={rows} keyOf={keyOf} />)}
      {!compare && (
        <ul className="mn-rows" aria-label={label}>
          {rows.map((row) => (
            <li key={keyOf(row)} className="mn-row" data-dim={dim?.(row) ? "" : undefined} data-strong={strong?.(row) ? "" : undefined}>
              <div className="mn-title">{title.cell(row)}</div>
              <Pairs columns={open} row={row} />
              {lead && <Breakdown lead={lead} folded={folded} row={row} />}
              {acts.length > 0 && <div className="mn-acts">{acts.map((c) => <div key={c.head}>{c.cell(row)}</div>)}</div>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
