import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { useReturnFocus } from "../../../lib/use-return-focus";
import { cn } from "../../../lib/utils";
import { DialogOverlay, DialogPortal } from "../../ui/dialog";

/**
 * A side panel on `sm` and up (right edge) and a bottom sheet below it (360px). Built on Radix Dialog, so it
 * traps focus, closes on Escape and on an overlay click, locks page scroll, and returns focus to whatever opened
 * it. `title` is required (it names the dialog); `description` is optional and, when omitted, the dialog
 * declares no description rather than a stale one. The body scrolls inside the sheet; `footer` stays pinned.
 * Controlled: pass `open` and `onOpenChange`.
 */
export function HrSheet({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  className
}: Readonly<{ open: boolean; onOpenChange: (open: boolean) => void; title: string; description?: string; children: ReactNode; footer?: ReactNode; className?: string }>) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPortal>
        <DialogOverlay />
        <SheetContent title={title} description={description} footer={footer} className={className}>
          {children}
        </SheetContent>
      </DialogPortal>
    </DialogPrimitive.Root>
  );
}

/** Mounts only while open, so useReturnFocus sees the element that opened the sheet. */
function SheetContent({ title, description, children, footer, className }: Readonly<{ title: string; description?: string; children: ReactNode; footer?: ReactNode; className?: string }>) {
  const onCloseAutoFocus = useReturnFocus(undefined);
  return (
    <DialogPrimitive.Content
      onCloseAutoFocus={onCloseAutoFocus}
      {...(description ? {} : { "aria-describedby": undefined })}
      className={cn(
        "hr-sheet fixed z-50 flex min-w-0 flex-col border border-border bg-popover text-popover-foreground shadow-lg outline-none",
        "inset-x-0 bottom-0 max-h-[85dvh] rounded-t-xl border-b-0",
        "sm:inset-x-auto sm:inset-y-0 sm:right-0 sm:max-h-none sm:w-[min(32rem,100vw)] sm:rounded-none sm:rounded-l-xl sm:border-b sm:border-r-0",
        className
      )}
    >
      <div className="flex min-w-0 items-start justify-between gap-3 border-b border-border p-4 pr-3">
        <div className="grid min-w-0 gap-1">
          <DialogPrimitive.Title className="min-w-0 break-words text-base font-semibold leading-tight">{title}</DialogPrimitive.Title>
          {description ? <DialogPrimitive.Description className="min-w-0 break-words text-sm text-muted-foreground">{description}</DialogPrimitive.Description> : null}
        </div>
        <DialogPrimitive.Close className="focus-ring grid h-[44px] w-[44px] shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
          <X className="h-4 w-4" aria-hidden="true" />
          <span className="sr-only">Close</span>
        </DialogPrimitive.Close>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">{children}</div>
      {footer ? <div className="flex min-w-0 flex-wrap justify-end gap-2 border-t border-border p-4">{footer}</div> : null}
    </DialogPrimitive.Content>
  );
}
