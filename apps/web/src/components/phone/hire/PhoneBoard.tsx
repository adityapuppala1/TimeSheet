/** A job's pipeline on a phone: the stages as chips, one stage at a time as rows, and "Move" opens a sheet of stages. */
import { Link } from "react-router";
import type { HrApplicationCard, HrBoardView, HrPipelineStage } from "@timesheet/shared";
import { cardLine, stageAge } from "../../../lib/hr-hiring-view";
import { cardStepBadge } from "../../../lib/hr-interviews";
import { initialsFor } from "../../AccountMenu";
import { Avatar, AvatarFallback } from "../../ui/avatar";
import { Button } from "../../ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "../../ui/sheet";
import { Chips, PhoneItem, PhoneList, Pill, type Tone } from "../kit";
import "./hire.css";

type Rounds = ReadonlyArray<{ name: string }>;

export interface BoardView {
  stageId: string;
  moving: HrApplicationCard | null;
}

interface Props {
  view: BoardView;
  onView: (next: BoardView) => void;
  board: HrBoardView;
  rounds?: Rounds;
  movable: (card: HrApplicationCard) => boolean;
  targets: (card: HrApplicationCard) => HrPipelineStage[];
  busy: boolean;
  onMove: (card: HrApplicationCard, toStageId: string) => void;
}

function tag(card: HrApplicationCard, rounds: Rounds | undefined): { tone: Tone; text: string } {
  if (card.status === "HIRED") return { tone: "good", text: "Hired" };
  const badge = cardStepBadge(card.nextStep, rounds);
  if (badge) return { tone: badge.warning ? "warn" : "plain", text: badge.text };
  if (card.waiting) return { tone: "warn", text: `Waiting on us, ${stageAge(card.stageDays)}` };
  return { tone: "plain", text: stageAge(card.stageDays) };
}

export function PhoneBoard({ view, onView, board, rounds, movable, targets, busy, onMove }: Readonly<Props>) {
  const { moving } = view;
  const column = board.columns.find((c) => c.stage.id === view.stageId) ?? board.columns.find((c) => c.total > 0) ?? board.columns[0];
  const setMoving = (card: HrApplicationCard | null) => onView({ stageId: column?.stage.id ?? "", moving: card });
  if (!column) return null;
  return (
    <>
      <Chips label="Stage" value={column.stage.id} onChange={(stageId) => onView({ stageId, moving: null })} options={board.columns.map((c) => ({ value: c.stage.id, label: c.stage.name, count: c.total }))} />
      {column.items.length === 0 && <p className="py-4 text-center text-sm text-muted-foreground">{`Nobody is in ${column.stage.name}.`}</p>}
      {column.items.length > 0 && (
        <PhoneList label={column.stage.name}>
          {column.items.map((card) => (
            <li key={card.id} data-card={card.id} className="hire-row">
              <Link to={`/app/hiring/candidates/${encodeURIComponent(card.id)}`} className="focus-ring">
                <Avatar aria-hidden="true" className="h-9 w-9">
                  <AvatarFallback className="bg-primary/10 text-primary">{initialsFor(card.name)}</AvatarFallback>
                </Avatar>
                <span className="min-w-0 flex-1">
                  <span className="phone-item-title">{card.name}</span>
                  <span className="phone-item-text">{cardLine(card)}</span>
                  {card.headline && <span className="phone-item-text">{card.headline}</span>}
                  <span className="mt-1 flex flex-wrap gap-1">
                    <Pill tone={tag(card, rounds).tone}>{tag(card, rounds).text}</Pill>
                    {card.possibleDuplicate && <Pill tone="info">Possible duplicate</Pill>}
                  </span>
                </span>
              </Link>
              {movable(card) && <Button type="button" variant="outline" aria-label={`Move ${card.name}`} aria-haspopup="dialog" onClick={() => setMoving(card)}>Move</Button>}
            </li>
          ))}
        </PhoneList>
      )}
      {column.total > column.items.length && <p className="text-xs text-muted-foreground">{`Showing ${column.items.length} of ${column.total}. The table has everyone.`}</p>}
      <Sheet open={moving !== null} onOpenChange={(open) => !open && setMoving(null)}>
        <SheetContent side="bottom" className="hire-more">
          <SheetTitle>{`Move ${moving?.name ?? ""}`}</SheetTitle>
          <SheetDescription>Choose the stage.</SheetDescription>
          <PhoneList label="Stages">
            {(moving ? targets(moving) : []).map((s) => (
              <PhoneItem
                key={s.id}
                title={s.name}
                disabled={busy}
                onClick={() => {
                  if (moving) onMove(moving, s.id);
                  setMoving(null);
                }}
              />
            ))}
          </PhoneList>
        </SheetContent>
      </Sheet>
    </>
  );
}
