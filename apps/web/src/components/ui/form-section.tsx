/**
 * Shared dialog-form layout: a small uppercase section heading over a two-column grid (one column below sm), and the
 * red required marker. Same look as the Log entry and Ticket entry forms. Optional fields are left unmarked.
 */
import { useId, type ReactNode } from "react";
import { cn } from "../../lib/utils";

/** A red asterisk after a label. Hidden from assistive tech: the control itself carries required / aria-required. */
export function RequiredMark() {
  return (
    <span aria-hidden="true" className="ml-0.5 text-destructive">
      *
    </span>
  );
}

/** A form-wide class for a field that spans both columns. */
export const FORM_FIELD_FULL = "sm:col-span-2";

export function FormSection({ title, children, className }: Readonly<{ title: string; children: ReactNode; className?: string }>) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={cn("grid min-w-0 gap-3", className)}>
      <h3 id={id} className="border-b border-border/60 pb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {title}
      </h3>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">{children}</div>
    </section>
  );
}

/** Wide dialog sheet: two columns from sm up. Always inset 1rem from the viewport; the body scrolls and DialogFooter sticks. */
export const FORM_DIALOG_CLASS = "max-h-[calc(100dvh-2rem)] min-w-0 overflow-y-auto sm:max-w-2xl";

/** The same red asterisk as RequiredMark, drawn by CSS so the label's text (and test/aria lookups of it) is unchanged. */
export const REQUIRED_LABEL_CLASS = "after:ml-0.5 after:text-destructive after:content-['*']";
