/** The board on a phone: one column at a time, chosen by chips. "Move" does what dragging a card does on a desktop. */
import { ticketStatuses, type TicketStatus } from "@timesheet/shared";
import { AlertTriangle, ArrowRight, Mail, Rows3, XCircle } from "lucide-react";
import { useState } from "react";
import { mayReopen, nextStatuses } from "../../../pages/Tickets";
import type { TicketRow } from "../../../services/api";
import { useAuthStore } from "../../../store/auth";
import { buildSwimlanes, useBoardMove } from "../../TicketKanban";
import { Face } from "../ticket/Face";
import { PickSheet } from "../ticket/PickSheet";
import { PRIORITY_TONE, PRIORITY_WORD, STATUS_WORD, typeWord } from "../ticket/words";
import { Chips, Pill } from "../kit";

const firstWithSome = (rows: TicketRow[]) => ticketStatuses.find((s) => rows.some((r) => r.status === s)) ?? ticketStatuses[0];

/** What the desktop's card says with small icons, in words here. */
function Marks({ row }: Readonly<{ row: TicketRow }>) {
  return (
    <span className="pw-meta pw-labels">
      <span>{typeWord(row.type)}</span>
      {row.source === "EMAIL" && <span><Mail aria-hidden="true" className="size-3.5" />From email</span>}
      {row.needsReview && <span><AlertTriangle aria-hidden="true" className="size-3.5 text-warning" />Needs review</span>}
      {row.testRuns[0]?.status === "FAILED" && <span><XCircle aria-hidden="true" className="size-3.5 text-destructive" />CI run failed</span>}
    </span>
  );
}

function Card({ row, onOpen, onMove }: Readonly<{ row: TicketRow; onOpen: (id: string) => void; onMove?: () => void }>) {
  return (
    <li className="pw-row">
      <div className="flex items-center justify-between gap-2">
        <span className="pw-key">{row.key}</span>
        <Pill tone={PRIORITY_TONE[row.priority]}>{PRIORITY_WORD[row.priority]}</Pill>
      </div>
      <button type="button" className="pw-open focus-ring" onClick={() => onOpen(row.id)}>{row.title}</button>
      <Marks row={row} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2 text-muted-foreground">
          {row.assignee ? <><Face name={row.assignee.name} url={row.assignee.avatarUrl} /><span className="min-w-0 wrap-anywhere">{row.assignee.name}</span></> : "Unassigned"}
        </span>
        {onMove && (
          <button type="button" className="pw-move focus-ring" aria-label={`Move ${row.key}`} onClick={onMove}>
            Move<ArrowRight aria-hidden="true" />
          </button>
        )}
      </div>
    </li>
  );
}

export function PhoneBoard({ tickets, onOpen }: Readonly<{ tickets: TicketRow[]; onOpen: (id: string) => void }>) {
  const user = useAuthStore((s) => s.user);
  const [chosen, setChosen] = useState<TicketStatus | null>(null);
  const [moving, setMoving] = useState<TicketRow | null>(null);
  const [byManager, setByManager] = useState(false);
  const { move, faceDialog } = useBoardMove();
  const column = chosen ?? firstWithSome(tickets);
  const inColumn = tickets.filter((t) => t.status === column);
  const lanes = byManager
    ? buildSwimlanes(inColumn).map((l) => ({ key: l.key, label: l.label, rows: l.byStatus[column] }))
    : [{ key: "all", label: "", rows: inColumn }];
  const targets = (row: TicketRow) => nextStatuses(row.status, mayReopen(user));
  return (
    <div className="grid gap-2">
      <Chips
        label="Column"
        value={column}
        onChange={setChosen}
        options={ticketStatuses.map((s) => ({ value: s, label: STATUS_WORD[s], count: tickets.filter((t) => t.status === s).length }))}
      />
      <button type="button" className="pw-toggle focus-ring" aria-pressed={byManager} onClick={() => setByManager(!byManager)}>
        <Rows3 aria-hidden="true" />Group by manager
      </button>
      {inColumn.length === 0 && <p className="phone-card text-muted-foreground">No tickets in {STATUS_WORD[column].toLowerCase()}.</p>}
      {lanes.map((lane) => (
        <div key={lane.key}>
          {lane.label && lane.rows.length > 0 && <h2 className="pw-group">{lane.label}</h2>}
          {lane.rows.length > 0 && (
            <ul className="phone-list">
              {lane.rows.map((row) => <Card key={row.id} row={row} onOpen={onOpen} onMove={targets(row).length ? () => setMoving(row) : undefined} />)}
            </ul>
          )}
        </div>
      ))}
      <PickSheet
        open={Boolean(moving)}
        title={moving ? `Move ${moving.key} to` : "Move to"}
        value=""
        options={moving ? targets(moving).map((s) => ({ value: s, label: STATUS_WORD[s] })) : []}
        onPick={(s) => moving && move(moving.id, s as TicketStatus)}
        onClose={() => setMoving(null)}
      />
      {faceDialog}
    </div>
  );
}
