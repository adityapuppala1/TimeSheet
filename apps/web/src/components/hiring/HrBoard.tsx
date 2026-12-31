/**
 * The job's board. Cards are dragged with a pointer, or moved with each card's "Move to" menu (keyboard and touch).
 * A hired card moves only for someone who may hire. After a move by menu, focus follows the card.
 * A move shows at once and is put back when the server refuses it. Cards stay in the order the server sent.
 */
import { useMutation, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FocusEvent, type ReactNode } from "react";
import { Link } from "react-router";
import type { HrApplicationCard, HrBoardView, HrPipelineStage } from "@timesheet/shared";
import { moveOnBoard } from "../../lib/hr-hiring";
import { cardStepBadge } from "../../lib/hr-interviews";
import { cardLine, stageAge } from "../../lib/hr-hiring-view";
import { serverMessage } from "../../lib/payroll";
import { hrHiringApi, refreshRecruiting } from "../../services/hr-hiring-api";
import { usePrefersReducedMotion } from "../../lib/use-motion";
import { initialsFor } from "../AccountMenu";
import { Avatar, AvatarFallback } from "../ui/avatar";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { HrMoveMenu } from "./HrMoveMenu";
import { usePhoneFrame } from "../../lib/phone-look";
import { PhoneBoard, type BoardView } from "../phone/hire/PhoneBoard";

interface Move {
  card: HrApplicationCard;
  toStageId: string;
  /** Chosen in the menu, so focus follows the card, also back when the server refuses. */
  byMenu?: boolean;
}

export function HrBoard({ board, boardKey, canMove, canHire, rounds }: Readonly<{ board: HrBoardView; boardKey: QueryKey; canMove: boolean; canHire: boolean; rounds?: ReadonlyArray<{ name: string }> }>) {
  const qc = useQueryClient();
  const phone = usePhoneFrame();
  const [view, setView] = useState<BoardView>({ stageId: "", moving: null });
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const [over, setOver] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  /** The card moved by menu, and the column where its button should get focus once it is there. */
  const follow = useRef<{ id: string; stageId: string } | null>(null);
  const move = useMutation({
    mutationFn: ({ card, toStageId }: Move) => hrHiringApi.move(card.id, { fromStageId: card.stageId, toStageId }),
    onMutate: async ({ card, toStageId }: Move) => {
      setProblem(null);
      await qc.cancelQueries({ queryKey: boardKey });
      const before = qc.getQueryData<HrBoardView>(boardKey);
      if (before) qc.setQueryData<HrBoardView>(boardKey, moveOnBoard(before, card.id, toStageId));
      return { before };
    },
    onSuccess: (_view, { card, toStageId }) => setSaid(`${card.name} moved to ${board.columns.find((c) => c.stage.id === toStageId)?.stage.name ?? "the next stage"}.`),
    onError: (err: unknown, { card, byMenu }, context) => {
      if (byMenu) follow.current = { id: card.id, stageId: card.stageId };
      if (context?.before) qc.setQueryData(boardKey, context.before);
      setProblem(`${card.name} was not moved. ${serverMessage(err, "Try again.")}`);
    },
    onSettled: () => refreshRecruiting(qc)
  });

  useEffect(() => {
    const wanted = follow.current;
    if (!wanted || !board.columns.some((c) => c.stage.id === wanted.stageId && c.items.some((i) => i.id === wanted.id))) return;
    follow.current = null;
    // Somebody who has gone elsewhere in the meantime keeps their place.
    if (document.activeElement !== document.body && !root.current?.contains(document.activeElement)) return;
    const card = [...(root.current?.querySelectorAll("[data-card]") ?? [])].find((el) => el.getAttribute("data-card") === wanted.id);
    (card?.querySelector<HTMLElement>("[data-move]") ?? card?.querySelector("a"))?.focus();
  }, [board]);

  const stages = board.columns.map((c) => c.stage);
  const movable = (card: HrApplicationCard) => canMove && (canHire || card.status !== "HIRED");
  const allowed = (card: HrApplicationCard, stage: HrPipelineStage) => stage.id !== card.stageId && (canHire || stage.kind !== "HIRED");
  const drop = (stage: HrPipelineStage, applicationId: string) => {
    setOver(null);
    const card = board.columns.flatMap((c) => c.items).find((i) => i.id === applicationId);
    if (card && !move.isPending && movable(card) && allowed(card, stage)) move.mutate({ card, toStageId: stage.id });
  };
  const choose = (card: HrApplicationCard, toStageId: string) => {
    follow.current = { id: card.id, stageId: toStageId };
    move.mutate({ card, toStageId, byMenu: true });
  };

  const messages = (
    <>
      {problem && <p role="alert" className="rounded-lg border border-destructive/30 px-3 py-2 text-sm text-destructive">{problem}</p>}
      <p role="status" className="sr-only">{said}</p>
    </>
  );
  if (phone) {
    return (
      <div className="grid min-w-0 gap-2">
        {messages}
        <PhoneBoard view={view} onView={setView} board={board} rounds={rounds} movable={movable} targets={(card) => stages.filter((s) => allowed(card, s))} busy={move.isPending} onMove={(card, toStageId) => move.mutate({ card, toStageId })} />
      </div>
    );
  }

  return (
    <div ref={root} className="grid min-w-0 gap-2">
      {messages}
      <Sideways count={board.columns.length}>
        {board.columns.map((column) => (
          <section
            key={column.stage.id}
            aria-label={column.stage.name}
            data-stage={column.stage.id}
            className={`grid w-56 grid-cols-1 shrink-0 grow snap-start content-start gap-2 rounded-xl border bg-muted/30 p-2 transition-colors ${over === column.stage.id ? "border-primary" : "border-border"}`}
            onDragOver={(e) => {
              if (!canMove) return;
              e.preventDefault();
              setOver(column.stage.id);
            }}
            onDragLeave={() => setOver(null)}
            onDrop={(e) => {
              e.preventDefault();
              if (canMove) drop(column.stage, e.dataTransfer.getData("text/plain"));
            }}
          >
            <h3 className="flex items-center justify-between gap-2 px-1 text-sm font-semibold">
              <span className="min-w-0 break-words">{column.stage.name}</span>
              <span className="tabular-nums text-muted-foreground">{column.total}</span>
            </h3>
            <ul className="grid min-w-0 grid-cols-1 gap-2">
              {column.items.map((card) => (
                <Card key={card.id} card={card} rounds={rounds} stages={stages.filter((s) => allowed(card, s))} canMove={movable(card)} busy={move.isPending} onMove={(toStageId) => choose(card, toStageId)} />
              ))}
            </ul>
            {column.items.length === 0 && <p className="px-1 text-xs text-muted-foreground">Nobody here.</p>}
            {column.total > column.items.length && <p className="px-1 text-xs text-muted-foreground">{`Showing ${column.items.length} of ${column.total}. The table has everyone.`}</p>}
          </section>
        ))}
      </Sideways>
    </div>
  );
}

/** Tabbing to a card in a cut-off column brings the whole column into view. */
const showColumn = (e: FocusEvent<HTMLElement>) => {
  if (e.target !== e.currentTarget) e.target.closest("section")?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
};

/** The columns in a row. When they do not all fit it says so, fades the cut edge and offers two arrows. */
function Sideways({ count, children }: Readonly<{ count: number; children: ReactNode }>) {
  const box = useRef<HTMLDivElement>(null);
  const reduced = usePrefersReducedMotion();
  const [more, setMore] = useState({ left: false, right: false });
  const measure = useCallback(() => {
    const el = box.current;
    if (!el) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setMore((now) => (now.left === left && now.right === right ? now : { left, right }));
  }, []);
  useEffect(() => {
    measure();
    if (!box.current) return;
    const watch = new ResizeObserver(measure);
    watch.observe(box.current);
    return () => watch.disconnect();
  }, [measure, count]);
  const scroll = (way: 1 | -1) => box.current?.scrollBy({ left: way * box.current.clientWidth * 0.8, behavior: reduced ? "auto" : "smooth" });
  return (
    <div className="grid min-w-0 gap-2">
      {(more.left || more.right) && (
        <div className="flex min-w-0 items-center justify-end gap-2">
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">{`Scroll sideways to see all ${count} stages.`}</p>
          <Button variant="outline" className="h-11 w-11 shrink-0 p-0" aria-label="Show earlier stages" disabled={!more.left} onClick={() => scroll(-1)}>
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </Button>
          <Button variant="outline" className="h-11 w-11 shrink-0 p-0" aria-label="Show later stages" disabled={!more.right} onClick={() => scroll(1)}>
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      )}
      <div className="relative min-w-0">
        <div ref={box} role="region" aria-label="Stages, scrolls sideways" tabIndex={0} onScroll={measure} onFocus={showColumn} className="focus-ring flex min-w-0 snap-x gap-3 overflow-x-auto rounded-xl pb-2">
          {children}
        </div>
        {more.right && <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 w-10 bg-linear-to-l from-background to-transparent" />}
      </div>
    </div>
  );
}

function Card({ card, rounds, stages, canMove, busy, onMove }: Readonly<{ card: HrApplicationCard; rounds?: ReadonlyArray<{ name: string }>; stages: HrPipelineStage[]; canMove: boolean; busy: boolean; onMove: (toStageId: string) => void }>) {
  const badge = cardStepBadge(card.nextStep, rounds);
  return (
    <li
      data-card={card.id}
      draggable={canMove}
      onDragStart={(e) => e.dataTransfer.setData("text/plain", card.id)}
      className={`grid min-w-0 grid-cols-1 gap-2 rounded-lg border border-border bg-card p-2.5 shadow-xs motion-safe:animate-fade-in ${canMove ? "cursor-grab active:cursor-grabbing" : ""}`}
    >
      <Link to={`/app/hiring/candidates/${encodeURIComponent(card.id)}`} className="focus-ring flex min-h-[44px] items-center gap-2 rounded-sm">
        <Avatar aria-hidden="true" className="h-8 w-8">
          <AvatarFallback className="bg-primary/10 text-primary">{initialsFor(card.name)}</AvatarFallback>
        </Avatar>
        <span className="grid min-w-0 grid-cols-1">
          <span className="break-words text-sm font-medium">{card.name}</span>
          <span className="break-words text-xs text-muted-foreground">{cardLine(card)}</span>
          {card.headline && <span className="break-words text-[11px] text-muted-foreground">{card.headline}</span>}
        </span>
      </Link>
      <div className="flex min-w-0 items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {badge && card.status !== "HIRED" && <Badge variant={badge.warning ? "warning" : "muted"}>{badge.text}</Badge>}
          {card.status === "HIRED" && <Badge variant="success">Hired</Badge>}
          {card.status !== "HIRED" && !badge && (
            <Badge variant={card.waiting ? "warning" : "muted"}>
              {card.waiting && <span className="sr-only">Waiting on us: </span>}
              {stageAge(card.stageDays)}
            </Badge>
          )}
          {card.possibleDuplicate && <Badge variant="info">Possible duplicate</Badge>}
        </div>
        {canMove && <HrMoveMenu name={card.name} stages={stages} busy={busy} onMove={onMove} callerFocuses />}
      </div>
    </li>
  );
}
