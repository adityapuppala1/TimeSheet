/** Small pieces shared by the Organisation page and the People settings sub-pages. */
import { Lock } from "lucide-react";
import { useId, type ReactNode } from "react";
import { serverMessage } from "../../lib/payroll";
import { runInBackground } from "../../lib/run-in-background";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { RequiredMark } from "../ui/form-section";
import { Label } from "../ui/label";
import { HrSheet } from "./ui";

export const HR_SELECT_CLASS = "focus-ring min-h-[44px] w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm disabled:opacity-60";
export const HR_CARD_CLASS = "grid min-w-0 gap-3 rounded-xl border border-border bg-card p-3 shadow-xs sm:p-4";

export function HrLoadError({ error, fallback, onRetry }: Readonly<{ error: unknown; fallback: string; onRetry: () => Promise<unknown> }>) {
  // Asking again for something that is not there changes nothing.
  const missing = (error as { response?: { status?: number } } | null)?.response?.status === 404;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/30 p-3">
      <p role="alert" className="min-w-0 break-words text-sm text-destructive">{serverMessage(error, fallback)}</p>
      {!missing && <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(onRetry())}>Try again</Button>}
    </div>
  );
}

export function HrReadOnlyNote({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <p className="flex items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
      <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
      {children}
    </p>
  );
}

export function HrConfirmDialog({ open, title, body, action, onConfirm, onClose }: Readonly<{ open: boolean; title: string; body: string; action: string; onConfirm: () => void; onClose: () => void }>) {
  return (
    <AlertDialog open={open} onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{body}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="min-h-[44px]">Cancel</AlertDialogCancel>
          <AlertDialogAction className="min-h-[44px]" onClick={onConfirm}>{action}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** A labelled control with its error and help tied by aria-describedby. */
export function HrField({ label, required = false, error, help, children }: Readonly<{ label: string; required?: boolean; error?: string; help?: string; children: (props: { id: string; "aria-invalid"?: true; "aria-describedby"?: string; "aria-required"?: "true" }) => ReactNode }>) {
  const id = useId();
  const described = [error ? `${id}-error` : "", help ? `${id}-help` : ""].filter(Boolean).join(" ");
  return (
    <div className="grid min-w-0 content-start gap-1.5">
      <Label htmlFor={id}>
        {label}
        {required && <RequiredMark />}
      </Label>
      {children({ id, "aria-invalid": error ? true : undefined, "aria-describedby": described || undefined, "aria-required": required ? "true" : undefined })}
      {help && <p id={`${id}-help`} className="text-xs text-muted-foreground">{help}</p>}
      {error && <p id={`${id}-error`} role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
  );
}

/** A form inside an HrSheet with Cancel and a submit button. */
export function HrSheetForm({ title, description, onClose, onSubmit, saving, problem, children, action = "Save", hold }: Readonly<{ title: string; description?: string; onClose: () => void; onSubmit: () => void; saving: boolean; problem: string | null; children: ReactNode; action?: string; /** Saving waits for this, and the button says what. */ hold?: string }>) {
  const formId = useId();
  return (
    <HrSheet
      open
      onOpenChange={(o) => !o && !saving && onClose()}
      title={title}
      description={description}
      footer={
        <>
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={saving} onClick={onClose}>Cancel</Button>
          <Button type="submit" form={formId} className="min-h-[44px]" disabled={saving || hold !== undefined}>{saving ? "Saving..." : (hold ?? action)}</Button>
        </>
      }
    >
      <form
        id={formId}
        noValidate
        className="grid min-w-0 gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          // A sheet opened from this form is portalled elsewhere, but its submit still travels up React's tree.
          e.stopPropagation();
          onSubmit();
        }}
      >
        {children}
        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      </form>
    </HrSheet>
  );
}
