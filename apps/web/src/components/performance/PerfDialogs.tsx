/** A dialog that asks for one text (a reason or a note) before an action. */
import { useState, type ReactNode } from "react";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { HrField } from "../people/hr-org-ui";
import { Textarea } from "../ui/textarea";

export function PerfTextDialog({ title, description, label, required = true, action, busy, problem, max = 500, onClose, onSubmit, children }: Readonly<{ title: string; description?: string; label: string; required?: boolean; action: string; busy: boolean; problem: string | null; max?: number; onClose: () => void; onSubmit: (text: string) => void; children?: ReactNode }>) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-h-[90dvh] w-[min(95vw,520px)] max-w-none overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        {children}
        <HrField label={label} required={required} error={error}>
          {(p) => <Textarea {...p} rows={3} maxLength={max} value={text} onChange={(e) => {
            setText(e.target.value);
            setError(undefined);
          }} />}
        </HrField>
        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button
            type="button"
            className="min-h-[44px]"
            disabled={busy}
            onClick={() => {
              if (required && !text.trim()) {
                setError("Write something first.");
                return;
              }
              setError(undefined);
              onSubmit(text.trim());
            }}
          >
            {action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
