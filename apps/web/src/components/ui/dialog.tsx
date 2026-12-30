import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { cn } from "../../lib/utils";
import { SheetGrabber } from "../phone/SheetGrabber";
import { stayOpenForMessages } from "../../lib/stay-open";
import { useReturnFocus } from "../../lib/use-return-focus";

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogPortal = DialogPrimitive.Portal;
export const DialogClose = DialogPrimitive.Close;

export const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn(
      "fixed inset-0 z-50 bg-black/55 backdrop-blur-xs motion-safe:data-[state=open]:animate-in motion-safe:data-[state=closed]:animate-out motion-safe:data-[state=closed]:fade-out-0 motion-safe:data-[state=open]:fade-in-0",
      className
    )}
    {...props}
  />
));
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName;

/** Mounts only while open (the portal renders it lazily), so the hook sees the element that opened the dialog. */
const ReturnFocusContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content>
>(({ onCloseAutoFocus, onInteractOutside, ...props }, ref) => (
  <DialogPrimitive.Content ref={ref} onCloseAutoFocus={useReturnFocus(onCloseAutoFocus)} onInteractOutside={stayOpenForMessages(onInteractOutside)} {...props} />
));
ReturnFocusContent.displayName = "ReturnFocusContent";

export const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content>
>(({ className, children, ...props }, ref) => (
  <DialogPortal>
    <DialogOverlay />
    <ReturnFocusContent
      ref={ref}
      data-phone-sheet="small"
      className={cn(
        // w-[calc(100%-2rem)] (not w-full) so a consumer that doesn't override width still
        // gets a mobile side gutter by default, instead of touching both screen edges —
        // many call sites already opt into `w-[min(95vw,560px)] max-w-none`-style overrides,
        // this just makes the un-migrated ones (every AlertDialog, a few Dialogs) consistent
        // with that pattern instead of an edge-to-edge dialog. twMerge (via cn) lets any
        // consumer-supplied width/max-width still win over this default.
        "fixed left-[50%] top-[50%] z-50 grid w-[calc(100%-2rem)] max-w-lg translate-x-[-50%] translate-y-[-50%] gap-4 border border-border bg-popover p-6 text-popover-foreground shadow-lg duration-200",
        // HEIGHT, for the same reason as width above. A centre-anchored dialog with no height
        // cap grows in BOTH directions as its content does, so a form that outgrows the viewport
        // pushes its own title off the top and its buttons off the bottom — with no scrollbar,
        // because the dialog is `position: fixed` and the page behind it is scroll-locked. That
        // is what typing a long ticket description did: the editor grew, and Create/Cancel left
        // the screen with no way to reach them. Capping the height puts the overflow inside the
        // dialog, where a scrollbar can exist.
        //
        // `dvh` not `vh`: on mobile Safari and Chrome `100vh` is the viewport with the URL bar
        // HIDDEN, so a `vh`-capped dialog still overflows by the height of the bar until you
        // scroll. `overscroll-contain` stops a flick at the end of the dialog's scroll from
        // chaining into the page behind it.
        "max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain",
        "motion-safe:data-[state=open]:animate-in motion-safe:data-[state=closed]:animate-out motion-safe:data-[state=closed]:fade-out-0 motion-safe:data-[state=open]:fade-in-0",
        "motion-safe:data-[state=closed]:zoom-out-95 motion-safe:data-[state=open]:zoom-in-95 motion-safe:data-[state=closed]:slide-out-to-left-1/2 motion-safe:data-[state=closed]:slide-out-to-top-[48%] motion-safe:data-[state=open]:slide-in-from-left-1/2 motion-safe:data-[state=open]:slide-in-from-top-[48%] sm:rounded-lg",
        className
      )}
      {...props}
    >
      <SheetGrabber />
      {children}
      {/* The glyph is 14px, which is a target a thumb misses. `after:` grows the HIT area to ~44px
          without moving or resizing anything visible — the pseudo-element belongs to the button, so it
          catches the tap. Applied here rather than at each call site because a close control this small
          is a problem in every dialog in the product, not only the AI ones. */}
      <DialogPrimitive.Close data-sheet-close className="focus-ring absolute right-4 top-4 rounded-sm opacity-70 transition after:absolute after:inset-[-16px] after:content-[''] hover:opacity-100 disabled:pointer-events-none sm:after:hidden">
        <X className="h-4 w-4" />
        <span className="sr-only">Close</span>
      </DialogPrimitive.Close>
    </ReturnFocusContent>
  </DialogPortal>
));
DialogContent.displayName = DialogPrimitive.Content.displayName;

export const DialogHeader = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn("flex flex-col space-y-1.5 text-center sm:text-left", className)} {...props} />
);
DialogHeader.displayName = "DialogHeader";

export const DialogFooter = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn("sticky -bottom-6 z-10 -mb-6 flex flex-col-reverse gap-2 bg-popover pb-6 pt-3 sm:flex-row sm:justify-end sm:space-x-2", className)} {...props} />
);
DialogFooter.displayName = "DialogFooter";

export const DialogTitle = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title ref={ref} className={cn("text-lg font-bold leading-none tracking-tight", className)} {...props} />
));
DialogTitle.displayName = DialogPrimitive.Title.displayName;

export const DialogDescription = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description ref={ref} className={cn("text-sm text-muted-foreground", className)} {...props} />
));
DialogDescription.displayName = DialogPrimitive.Description.displayName;
