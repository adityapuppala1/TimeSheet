/** "Move to": a menu that moves only when a stage is chosen, by pointer, touch or keyboard. */
import { ChevronDown } from "lucide-react";
import { useRef } from "react";
import type { HrPipelineStage } from "@timesheet/shared";
import { Button } from "../ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu";

interface Props {
  name: string;
  stages: HrPipelineStage[];
  /** While a move is being saved. The button itself stays focusable. */
  busy: boolean;
  onMove: (toStageId: string) => void;
  /** The caller puts focus where the moved thing went, so the button must not take it back after a choice. */
  callerFocuses?: boolean;
}

export function HrMoveMenu({ name, stages, busy, onMove, callerFocuses = false }: Readonly<Props>) {
  const chose = useRef(false);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" data-move="" aria-label={`Move ${name}`} className="min-h-[44px] shrink-0 px-3">
          Move to
          <ChevronDown className="ml-1 h-4 w-4" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(e) => {
          if (callerFocuses && chose.current) e.preventDefault();
          chose.current = false;
        }}
      >
        {stages.map((s) => (
          <DropdownMenuItem
            key={s.id}
            className="min-h-[44px]"
            disabled={busy}
            onSelect={() => {
              chose.current = true;
              onMove(s.id);
            }}
          >
            {s.name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
