/**
 * The "Auto-closed" marker for a punch-out the workspace closed automatically (lib/auto-punch-out.ts).
 *
 * Two forms, because the marker sits in two kinds of place: on its own (the day sheet, the Today
 * card), where it is a focusable tooltip trigger; and inside something already clickable (a board
 * card, a table row), where a second interactive element would be nested inside the first, so it
 * carries the explanation as a native title plus screen-reader text instead.
 */
import { Clock3 } from "lucide-react";
import { AUTO_CLOSED_LABEL, AUTO_CLOSED_TOOLTIP } from "../../lib/auto-punch-out";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";

export function AutoClosedBadge({ nested = false, className }: Readonly<{ nested?: boolean; className?: string }>) {
  const badge = (
    <Badge variant="warning" className={cn("gap-1 whitespace-nowrap", className)} title={nested ? AUTO_CLOSED_TOOLTIP : undefined}>
      <Clock3 className="h-3 w-3" aria-hidden="true" />
      {AUTO_CLOSED_LABEL}
      {nested && <span className="sr-only">: {AUTO_CLOSED_TOOLTIP}</span>}
    </Badge>
  );
  if (nested) return badge;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} className="focus-ring inline-flex rounded-full" aria-label={`${AUTO_CLOSED_LABEL}: ${AUTO_CLOSED_TOOLTIP}`}>
          {badge}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs whitespace-normal">{AUTO_CLOSED_TOOLTIP}</TooltipContent>
    </Tooltip>
  );
}
