/** One table of the handover list: a row per open item on a desk screen, a card per row on a phone. */
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Link } from "react-router";
import { type HrOrgPerson, HR_HANDOVER_NOTE_MAX, HR_HANDOVER_STATE_LABELS, HR_HANDOVER_SUGGEST_REASON_LABELS, type HrHandoverRow, type HrHandoverState } from "@timesheet/shared";
import { useDebouncedValue } from "../../hooks/use-debounced-value";
import { HIDDEN_TITLE, canTick, editOf, rowKey, type HandoverEdit, type HandoverEdits } from "../../lib/hr-handover";
import { hrExitWorkApi, hrHandoverKey } from "../../services/hr-exit-work-api";
import { HrField, HrLoadError, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { HrSheet } from "../people/ui";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { Tag } from "./exit-ui";

const STATE_TONES: Record<HrHandoverState, "warning" | "info" | "success" | "muted"> = { OPEN: "warning", PLANNED: "info", DONE: "success", GONE: "muted" };
const SEARCH = "__search__";

export interface RowsProps {
  exitId: string;
  /** The reader hands work over (the manager, or HR who manages). */
  mayApply: boolean;
  rows: HrHandoverRow[];
  edits: HandoverEdits;
  names: Record<string, string>;
  chosen: ReadonlySet<string>;
  drafted: ReadonlySet<string>;
  onEdit: (row: HrHandoverRow, edit: HandoverEdit, person?: HrOrgPerson) => void;
  onChoose: (row: HrHandoverRow, on: boolean) => void;
}

function PersonSearch({ exitId, onPick, onClose }: Readonly<{ exitId: string; onPick: (p: HrOrgPerson) => void; onClose: () => void }>) {
  const [text, setText] = useState("");
  const term = useDebouncedValue(text.trim().length >= 2 ? text.trim() : "", 250);
  const people = useQuery({ queryKey: [...hrHandoverKey(exitId), "people", term], queryFn: () => hrExitWorkApi.people(exitId, term), enabled: term !== "", retry: false });
  return (
    <HrSheet open onOpenChange={(o) => !o && onClose()} title="Choose the new owner">
      <HrField label="Search by name" help="Type two letters or more.">
        {(p) => <Input {...p} type="search" className="min-h-[44px]" autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} />}
      </HrField>
      {people.isError && <HrLoadError error={people.error} fallback="People could not be searched." onRetry={() => people.refetch()} />}
      {people.data && people.data.length === 0 && <p className="mt-3 text-sm text-muted-foreground">{`No one called “${term}”.`}</p>}
      <ul className="mt-3 grid min-w-0 gap-2">
        {people.data?.map((person) => (
          <li key={person.id}>
            <Button variant="outline" className="min-h-[44px] w-full justify-start" onClick={() => onPick(person)}>
              {person.name}
            </Button>
          </li>
        ))}
      </ul>
    </HrSheet>
  );
}

function Cell({ label, children }: Readonly<{ label: string; children: React.ReactNode }>) {
  return (
    <div className="grid min-w-0 grid-cols-[6.5rem_minmax(0,1fr)] gap-2 md:block">
      <span className="text-xs text-muted-foreground md:sr-only">{label}</span>
      <div className="min-w-0 break-words">{children}</div>
    </div>
  );
}

function Row({ row, edit, tickable, names, chosen, drafted, onEdit, onChoose, onSearch }: Readonly<{ row: HrHandoverRow; edit: HandoverEdit; tickable: boolean; names: Record<string, string>; chosen: boolean; drafted: boolean; onEdit: RowsProps["onEdit"]; onChoose: RowsProps["onChoose"]; onSearch: (row: HrHandoverRow) => void }>) {
  const id = useId();
  const [noting, setNoting] = useState(false);
  const title = row.title ?? HIDDEN_TITLE[row.kind];
  const label = row.code ?? title;
  const options = new Map<string, string>();
  if (row.suggested) options.set(row.suggested.id, row.suggested.name);
  if (row.newOwner) options.set(row.newOwner.id, row.newOwner.name);
  if (edit.newOwnerId) options.set(edit.newOwnerId, names[edit.newOwnerId] ?? options.get(edit.newOwnerId) ?? "Chosen person");
  const settled = row.state === "DONE" || row.state === "GONE";
  return (
    <li className="grid min-w-0 gap-2 py-3 text-sm md:grid-cols-[2.75rem_minmax(0,2fr)_minmax(0,1.2fr)_minmax(0,1.3fr)_9rem] md:items-start">
      <label className="grid min-h-[44px] w-11 place-items-center">
        <Checkbox checked={chosen} disabled={!tickable} aria-label={`Choose ${label}`} onCheckedChange={(v) => onChoose(row, v === true)} />
      </label>
      <Cell label="Work">
        <p className="font-semibold">{row.link ? <Link to={row.link} className="focus-ring rounded hover:underline">{title}</Link> : title}</p>
        <p className="text-xs text-muted-foreground">{[row.code, row.detail].filter(Boolean).join(" · ")}</p>
        {drafted && <p className="mt-1"><Tag tone="info">AI draft</Tag></p>}
        {!noting && !drafted && edit.note && <p className="mt-1 text-sm">{edit.note}</p>}
        {(noting || drafted) && (
          <div className="mt-2 grid gap-1">
            <Label htmlFor={`${id}-note`} className="sr-only">{`Note for ${label}`}</Label>
            <Textarea id={`${id}-note`} rows={3} maxLength={HR_HANDOVER_NOTE_MAX} value={edit.note} onChange={(e) => onEdit(row, { ...edit, note: e.target.value })} />
          </div>
        )}
        {row.can.plan && !noting && !drafted && (
          <Button type="button" variant="link" className="h-auto min-h-[44px] p-0" aria-label={`${edit.note ? "Edit" : "Add"} note for ${label}`} onClick={() => setNoting(true)}>
            {edit.note ? "Edit note" : "Add note"}
          </Button>
        )}
      </Cell>
      <Cell label="Suggested">
        {row.suggested ? <p className="font-medium">{row.suggested.name}</p> : <span className="text-muted-foreground">No suggestion</span>}
        {row.suggested && row.suggestedWhy && <p className="text-xs text-muted-foreground">{HR_HANDOVER_SUGGEST_REASON_LABELS[row.suggestedWhy]}</p>}
      </Cell>
      <Cell label="New owner">
        {row.why && <span className="text-muted-foreground">{row.why}</span>}
        {!row.why && (settled || !row.can.plan) && <span className="font-medium">{row.newOwner?.name ?? "Not chosen"}</span>}
        {!row.why && !settled && row.can.plan && (
          <select
            className={HR_SELECT_CLASS}
            aria-label={`New owner for ${label}`}
            value={edit.newOwnerId ?? ""}
            onChange={(e) => (e.target.value === SEARCH ? onSearch(row) : onEdit(row, { ...edit, newOwnerId: e.target.value || null }))}
          >
            <option value="">Not chosen</option>
            {[...options].map(([value, name]) => <option key={value} value={value}>{name}</option>)}
            <option value={SEARCH}>Someone else...</option>
          </select>
        )}
        {row.newOwnerLeaving && edit.newOwnerId === row.newOwner?.id && <p className="mt-1 text-xs text-warning-ink">This person is leaving too.</p>}
      </Cell>
      <Cell label="State">
        <Tag tone={STATE_TONES[row.state]}>{HR_HANDOVER_STATE_LABELS[row.state]}</Tag>
      </Cell>
    </li>
  );
}

export function HandoverRows(props: Readonly<RowsProps>) {
  const [searching, setSearching] = useState<HrHandoverRow | null>(null);
  const { rows, edits, names, chosen, drafted, onEdit } = props;
  return (
    <>
      <div aria-hidden="true" className="hidden gap-2 border-b border-border pb-2 text-xs font-medium text-muted-foreground md:grid md:grid-cols-[2.75rem_minmax(0,2fr)_minmax(0,1.2fr)_minmax(0,1.3fr)_9rem]">
        <span />
        <span>Work</span>
        <span>Suggested</span>
        <span>New owner</span>
        <span>State</span>
      </div>
      <ul className="grid min-w-0 divide-y divide-border">
        {rows.map((row) => (
          <Row key={rowKey(row)} row={row} edit={editOf(row, edits)} tickable={canTick(row, edits, props.mayApply)} names={names} chosen={chosen.has(rowKey(row))} drafted={drafted.has(rowKey(row))} onEdit={onEdit} onChoose={props.onChoose} onSearch={setSearching} />
        ))}
      </ul>
      {searching && (
        <PersonSearch
          exitId={props.exitId}
          onClose={() => setSearching(null)}
          onPick={(person) => {
            onEdit(searching, { ...editOf(searching, edits), newOwnerId: person.id }, person);
            setSearching(null);
          }}
        />
      )}
    </>
  );
}
