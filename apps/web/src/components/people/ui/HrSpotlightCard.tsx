import { Slot } from "@radix-ui/react-slot";
import type { HTMLAttributes, PointerEvent } from "react";
import { cn } from "../../../lib/utils";
import { handleSpotlight } from "../../marketing/spotlight";

/**
 * A card with a soft glow under the pointer (`.spotlight-card` in index.css). The position is written
 * to CSS variables, so a pointer move never re-renders React. `asChild` puts it on a Link or a button.
 */
export function HrSpotlightCard({ asChild = false, className, onPointerMove, ...props }: HTMLAttributes<HTMLElement> & { asChild?: boolean }) {
  const Tag = asChild ? Slot : "div";
  return (
    <Tag
      className={cn("spotlight-card hr-card rounded-lg border border-border bg-card", className)}
      onPointerMove={(event: PointerEvent<HTMLElement>) => {
        handleSpotlight(event as PointerEvent<HTMLDivElement>);
        onPointerMove?.(event);
      }}
      {...(props as HTMLAttributes<HTMLDivElement>)}
    />
  );
}
