/**
 * The shape every person form on User Management shares (edit someone, invite someone): a large
 * dialog with the person as a ProfileCard on the left (on top on a phone), the form in labelled
 * sections with an icon each, two columns of fields on a wide screen and one on a phone, and the
 * Save / Cancel bar pinned to the bottom so it is reachable however long the form gets.
 *
 * Layout only: what a form saves and how it validates stay with the form that uses this.
 *
 * Phones get the whole screen (no rounded corners, full dynamic height); from `sm` up it is a
 * centred dialog up to max-w-5xl and 90% of the viewport's height. Only the body scrolls.
 */
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../lib/utils";
import { DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Label } from "./ui/label";

export function PersonFormDialogContent({
  title,
  description,
  aside,
  asideLabel,
  footer,
  children
}: Readonly<{ title: ReactNode; description?: ReactNode; aside?: ReactNode; asideLabel?: string; footer: ReactNode; children: ReactNode }>) {
  return (
    <DialogContent className="flex h-[100dvh] max-h-[100dvh] w-full max-w-none flex-col gap-0 overflow-hidden rounded-none p-0 sm:h-auto sm:max-h-[90dvh] sm:w-[min(95vw,64rem)] sm:rounded-xl">
      <DialogHeader className="shrink-0 border-b px-5 py-4 pr-12 text-left sm:px-6">
        <DialogTitle>{title}</DialogTitle>
        {description && <DialogDescription>{description}</DialogDescription>}
      </DialogHeader>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-5 sm:px-6">
        <div className={cn("grid min-w-0 gap-6", aside && "lg:grid-cols-[16rem_minmax(0,1fr)]")}>
          {aside && (
            <aside className="min-w-0 lg:sticky lg:top-0 lg:self-start" aria-label={asideLabel}>
              <div className="mx-auto max-w-[16rem] lg:max-w-none">{aside}</div>
            </aside>
          )}
          <div className="grid min-w-0 content-start gap-5">{children}</div>
        </div>
      </div>
      <div className="flex shrink-0 flex-col-reverse gap-2 border-t bg-popover/95 px-5 py-3 backdrop-blur supports-[backdrop-filter]:bg-popover/80 sm:flex-row sm:items-center sm:justify-end sm:px-6">
        {footer}
      </div>
    </DialogContent>
  );
}

/** One labelled group of the form: an icon, a heading, an optional line, the fields in two columns. */
export function FormSection({ icon: Icon, title, description, children, className }: Readonly<{ icon: LucideIcon; title: string; description?: ReactNode; children: ReactNode; className?: string }>) {
  return (
    <section className={cn("grid min-w-0 gap-3 rounded-xl border bg-card/60 p-4", className)}>
      <div className="flex min-w-0 items-start gap-2.5">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <Icon className="h-4 w-4" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h3 className="text-sm font-semibold leading-7">{title}</h3>
          {description && <p className="text-xs text-muted-foreground">{description}</p>}
        </div>
      </div>
      <div className="grid min-w-0 gap-4 sm:grid-cols-2">{children}</div>
    </section>
  );
}

/** A field: label, control, an optional hint. `wide` spans both columns. */
export function FormField({ label, htmlFor, hint, wide, children }: Readonly<{ label: ReactNode; htmlFor?: string; hint?: ReactNode; wide?: boolean; children: ReactNode }>) {
  return (
    <div className={cn("grid min-w-0 content-start gap-1.5", wide && "sm:col-span-2")}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** A value the form shows but does not change (set elsewhere, e.g. by CSV import). */
export function ReadOnlyField({ label, value, hint }: Readonly<{ label: string; value?: string | null; hint?: ReactNode }>) {
  return (
    <div className="grid min-w-0 content-start gap-1.5">
      <span className="text-sm font-medium leading-none">{label}</span>
      <p className="flex h-10 min-w-0 items-center truncate rounded-md border border-dashed px-3 text-sm text-muted-foreground">{value || "Not set"}</p>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
