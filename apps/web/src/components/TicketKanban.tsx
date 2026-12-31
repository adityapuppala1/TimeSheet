/**
 * Kanban board view for Tickets.tsx — one droppable column per TicketStatus, draggable cards.
 * WHY dropping a card just calls the existing status-update endpoint (no new backend route):
 * the server already owns the "is this transition legal" rule (`ticketStatusTransitions`), so
 * reusing it means the board can never drift out of sync with what the list view enforces.
 * HOW an illegal drop "snaps back": columns render straight off the React Query cache, never
 * local drag state, so when a rejected transition's mutation fails, invalidating the cache
 * just re-fetches the *unchanged* server state — the card visually returns on its own, no
 * explicit revert logic needed.
 * `PointerSensor`'s 8px activation distance is what lets a plain click (open the ticket) and a
 * real drag (move columns) coexist on the same card without one interpreting as the other.
 */
import { DndContext, DragOverlay, PointerSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Mail, Rows3, SquareStack, XCircle } from "lucide-react";
import { useState } from "react";
import { ticketStatuses, type TicketStatus } from "@timesheet/shared";
import { iconForType, initialsFor, PRIORITY_VARIANT, serverMessage, STATUS_VARIANT } from "../pages/Tickets";
import { TONE_ACCENT_CLASS, TONE_BORDER_CLASS } from "../lib/ticket-visuals";
import { fileUrl, ticketApi, type TicketRow } from "../services/api";
import { applyOptimistic, replaceById, rollbackOptimistic, settleOptimistic } from "../lib/optimistic";
import { staggerStyle } from "../lib/use-motion";
import { cn } from "../lib/utils";
import { useFaceStatus } from "../lib/use-face-status";
import { FaceVerificationDialog } from "./FaceVerificationDialog";
import { Avatar, AvatarFallback, AvatarImage } from "./ui/avatar";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { toast } from "./ui/toaster";

export const COLUMN_LABEL: Record<TicketStatus, string> = {
  OPEN: "Open",
  IN_PROGRESS: "In progress",
  IN_REVIEW: "In review",
  RESOLVED: "Resolved",
  CLOSED: "Closed",
  REOPENED: "Reopened"
};

function TicketCard({ ticket }: { ticket: TicketRow }) {
  const TypeIcon = iconForType(ticket.type);
  const avatarSrc = fileUrl(ticket.assignee?.avatarUrl);
  return (
    <div data-kanban-card className="pressable grid gap-2 rounded-lg border border-border bg-card p-3 text-sm shadow-xs">
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span className="font-mono">{ticket.key}</span>
        {ticket.source === "EMAIL" && <Mail className="h-3 w-3" />}
        {ticket.needsReview && <AlertTriangle className="h-3 w-3 text-warning" />}
        {ticket.testRuns[0]?.status === "FAILED" && (
          <span title="Latest CI run failed" className="inline-flex items-center gap-0.5 text-destructive">
            <XCircle className="h-3 w-3" />
          </span>
        )}
      </div>
      <p className="line-clamp-2 font-medium leading-snug">{ticket.title}</p>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <TypeIcon className="h-3.5 w-3.5 text-muted-foreground" />
          <Badge variant={PRIORITY_VARIANT[ticket.priority]}>{ticket.priority}</Badge>
        </div>
        {ticket.assignee ? (
          <Avatar className="h-6 w-6">
            {avatarSrc ? <AvatarImage src={avatarSrc} alt={ticket.assignee.name} /> : null}
            <AvatarFallback className="text-[10px]">{initialsFor(ticket.assignee.name)}</AvatarFallback>
          </Avatar>
        ) : (
          <span className="text-[10px] text-muted-foreground">Unassigned</span>
        )}
      </div>
    </div>
  );
}

function DraggableCard({ ticket, onOpen, index = 0 }: { ticket: TicketRow; onOpen: (id: string) => void; index?: number }) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({ id: ticket.id });
  return (
    <div
      ref={setNodeRef}
      data-kanban-draggable={ticket.id}
      {...listeners}
      {...attributes}
      onClick={() => !isDragging && onOpen(ticket.id)}
      // V12 10.2: a column ARRIVES rather than blinking into place. The delay is capped so a long
      // column's last card is not visibly late; under reduced motion `.stagger-in` has no rule at
      // all. Dropped WHILE dragging: an entry animation on the card under the pointer would fight
      // dnd-kit's own transform.
      className={cn("cursor-grab touch-none active:cursor-grabbing", !isDragging && "stagger-in")}
      style={{
        opacity: isDragging ? 0.4 : 1,
        transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined,
        ...(isDragging ? {} : staggerStyle(index))
      }}
    >
      <TicketCard ticket={ticket} />
    </div>
  );
}

/** `droppableId` is `${laneKey}::${status}` — unique per swimlane, since plain `status` alone
 *  would collide once the same status column exists once per swimlane (see TicketKanban's
 *  swimlane-grouping mode). Single-lane mode just uses one fixed laneKey, so this is a no-op
 *  there. `maxHeight` shrinks per-lane so several swimlanes fit on screen without each one
 *  claiming a full 70vh scroll area. */
function KanbanColumn({
  status,
  droppableId,
  tickets,
  onOpen,
  maxHeight
}: {
  status: TicketStatus;
  droppableId: string;
  tickets: TicketRow[];
  onOpen: (id: string) => void;
  maxHeight?: string;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: droppableId });
  return (
    <div
      ref={setNodeRef}
      data-kanban-column={status}
      // The column wears its status colour as a top border and a dot — the SAME tone the badge and
      // the list's group heading use (lib/ticket-visuals.ts), so a column and a pill can never disagree.
      className={`grid w-72 shrink-0 auto-rows-min gap-2 rounded-lg border border-t-2 p-2 transition-colors ${isOver ? "border-primary bg-primary/5" : "border-border bg-muted/30"} ${TONE_BORDER_CLASS[STATUS_VARIANT[status] ?? "muted"]}`}
    >
      <div className="flex items-center justify-between px-1 py-1">
        <div className="flex items-center gap-2">
          <span aria-hidden className={`h-2.5 w-2.5 rounded-full ${TONE_ACCENT_CLASS[STATUS_VARIANT[status] ?? "muted"]}`} />
          <Badge variant={STATUS_VARIANT[status]}>{COLUMN_LABEL[status]}</Badge>
        </div>
        <span className="text-xs text-muted-foreground">{tickets.length}</span>
      </div>
      <div className="grid gap-2 overflow-y-auto pb-2" style={{ maxHeight: maxHeight ?? "70vh" }}>
        {tickets.map((t, index) => (
          <DraggableCard key={t.id} ticket={t} onOpen={onOpen} index={index} />
        ))}
        {tickets.length === 0 && <p className="px-2 py-6 text-center text-xs text-muted-foreground">No tickets</p>}
      </div>
    </div>
  );
}

const UNASSIGNED_LANE_KEY = "__unassigned__";

interface Swimlane {
  key: string;
  label: string;
  byStatus: Record<TicketStatus, TicketRow[]>;
}

/** Groups tickets into one swimlane per assignee.manager — "TL/Manager mapping, new surfaces
 *  on existing data" from docs/ROADMAP.md, reusing the same manager relation the org-chart view
 *  (Team page) reads, just grouping tickets by it instead of listing people. A ticket with no
 *  assignee, or an assignee with no manager, lands in a trailing "Unassigned / no manager" lane
 *  rather than being dropped — every ticket must appear in exactly one lane. */
export function buildSwimlanes(tickets: TicketRow[]): Swimlane[] {
  const lanes = new Map<string, Swimlane>();

  function emptyByStatus(): Record<TicketStatus, TicketRow[]> {
    return { OPEN: [], IN_PROGRESS: [], IN_REVIEW: [], RESOLVED: [], CLOSED: [], REOPENED: [] };
  }

  for (const ticket of tickets) {
    const manager = ticket.assignee?.manager;
    const key = manager?.id ?? UNASSIGNED_LANE_KEY;
    const label = manager?.name ?? "Unassigned / no manager";
    let lane = lanes.get(key);
    if (!lane) {
      lane = { key, label, byStatus: emptyByStatus() };
      lanes.set(key, lane);
    }
    lane.byStatus[ticket.status].push(ticket);
  }

  // Unassigned lane always last, everything else alphabetical by manager name — stable
  // ordering so the board doesn't visually reshuffle lanes between re-renders.
  return Array.from(lanes.values()).sort((a, b) => {
    if (a.key === UNASSIGNED_LANE_KEY) return 1;
    if (b.key === UNASSIGNED_LANE_KEY) return -1;
    return a.label.localeCompare(b.label);
  });
}

const SINGLE_LANE_KEY = "__all__";

/** A move from one column to another, by drag and drop here and by the "Move" button of the phone's board. */
export function useBoardMove() {
  const queryClient = useQueryClient();
  const moveStatus = useMutation({
    mutationFn: ({ id, status, faceVerificationId }: { id: string; status: TicketStatus; faceVerificationId?: string }) =>
      ticketApi.updateStatus(id, status, faceVerificationId),
    // V12 10.1 — the card stays in the column it was dropped into. Without this it snapped back to
    // its old column and waited for the refetch, which reads as "the drop did not work".
    onMutate: ({ id, status }) =>
      applyOptimistic<TicketRow[]>(queryClient, [
        { key: ["tickets"], update: (rows) => replaceById(rows, id, { status }) }
      ]),
    onSettled: () => settleOptimistic(queryClient, [["tickets"]]),
    onError: (err: any, _vars, context) => {
      rollbackOptimistic(queryClient, context);
      toast.error("Couldn't move ticket", { description: serverMessage(err, "That status change isn't allowed.") });
    }
  });

  // Face (identity) verification for drag-moves — same requireForTicket policy as the detail
  // drawer's status select. The drop is parked while the check runs, then replayed with the
  // verification id.
  const faceStatus = useFaceStatus();
  const [pendingMove, setPendingMove] = useState<{ id: string; status: TicketStatus } | null>(null);
  const move = (id: string, status: TicketStatus) => {
    if (faceStatus.data?.requiredForTicket) {
      setPendingMove({ id, status });
      return;
    }
    moveStatus.mutate({ id, status });
  };
  const faceDialog = (
    <FaceVerificationDialog
      open={pendingMove !== null}
      onOpenChange={(open) => !open && setPendingMove(null)}
      context="TICKET"
      actionLabel="move this ticket"
      onVerified={(verificationId) => {
        const parked = pendingMove;
        setPendingMove(null);
        if (parked) moveStatus.mutate({ ...parked, faceVerificationId: verificationId });
      }}
    />
  );
  return { move, faceDialog, moving: moveStatus.isPending };
}

export function TicketKanban({ tickets, onOpenTicket }: { tickets: TicketRow[]; onOpenTicket: (id: string) => void }) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const [grouped, setGrouped] = useState(false);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 8 } }));
  const { move, faceDialog } = useBoardMove();

  const activeTicket = tickets.find((t) => t.id === activeId) ?? null;

  // Swimlane mode has at least one manager on some assignee to be worth showing — otherwise
  // every ticket would land in the single "Unassigned / no manager" lane, which is strictly
  // less useful than the plain single-lane board. The toggle button still always renders
  // (an admin might expect it), it just won't visually change anything in that edge case.
  const swimlanes = grouped ? buildSwimlanes(tickets) : [{ key: SINGLE_LANE_KEY, label: "", byStatus: (() => {
    const byStatus: Record<TicketStatus, TicketRow[]> = { OPEN: [], IN_PROGRESS: [], IN_REVIEW: [], RESOLVED: [], CLOSED: [], REOPENED: [] };
    for (const t of tickets) byStatus[t.status].push(t);
    return byStatus;
  })() }];

  function handleDragEnd(event: DragEndEvent) {
    setActiveId(null);
    const { active, over } = event;
    if (!over) return;
    const ticket = tickets.find((t) => t.id === active.id);
    // droppableId is "laneKey::STATUS" (see KanbanColumn) — status is always the part after the
    // last "::", regardless of which lane the card was dropped into (dropping into a different
    // manager's lane doesn't reassign the ticket, only a status column change does anything).
    const newStatus = String(over.id).split("::").pop() as TicketStatus;
    if (!ticket || ticket.status === newStatus) return;
    move(ticket.id, newStatus);
  }

  return (
    <div className="grid gap-3">
      <div className="flex justify-end">
        <Button
          variant="outline"
          size="sm"
          onClick={() => setGrouped((v) => !v)}
          title="Group ticket cards into one row per assignee's manager"
        >
          {grouped ? <Rows3 className="h-3.5 w-3.5" /> : <SquareStack className="h-3.5 w-3.5" />}
          {grouped ? "Ungroup" : "Group by manager"}
        </Button>
      </div>

      <DndContext
        sensors={sensors}
        onDragStart={(e) => setActiveId(String(e.active.id))}
        onDragEnd={handleDragEnd}
        onDragCancel={() => setActiveId(null)}
      >
        <div className="grid gap-4">
          {swimlanes.map((lane) => (
            <div key={lane.key} className="grid gap-2">
              {grouped && (
                <div className="flex items-center gap-2 px-1">
                  <p className="text-sm font-semibold">{lane.label}</p>
                  <span className="text-xs text-muted-foreground">
                    {ticketStatuses.reduce((sum, s) => sum + lane.byStatus[s].length, 0)} ticket(s)
                  </span>
                </div>
              )}
              <div className="flex gap-3 overflow-x-auto pb-2">
                {ticketStatuses.map((status) => (
                  <KanbanColumn
                    key={status}
                    status={status}
                    droppableId={`${lane.key}::${status}`}
                    tickets={lane.byStatus[status]}
                    onOpen={onOpenTicket}
                    maxHeight={grouped ? "40vh" : "70vh"}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
        <DragOverlay>{activeTicket ? <div className="w-72"><TicketCard ticket={activeTicket} /></div> : null}</DragOverlay>
      </DndContext>

      {faceDialog}
    </div>
  );
}
