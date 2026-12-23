/**
 * The note for a checklist task: optional for Done, required (3 to 500 characters) for Blocked and Skip.
 * The typed note lives only in this dialog's state and is cleared on close. Plain text only (D14: free text may
 * hold personal details, so the help says not to type them).
 */
import { useId, useRef, useState } from "react";
import { HR_CHECKLIST_NOTE_MAX } from "@timesheet/shared";
import { HR_CHECKLIST_NOTE_HELP, noteValid } from "../../lib/hr-checklists";
import { runInBackground } from "../../lib/run-in-background";
import type { ChecklistNoteMode } from "../../lib/use-checklist-actions";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Label } from "../ui/label";
import { REQUIRED_LABEL_CLASS } from "../ui/form-section";
import { Textarea } from "../ui/textarea";

const TEXT: Record<ChecklistNoteMode, { title: string; label: string; submit: string; required: boolean }> = {
  done: { title: "Mark this task done", label: "Note", submit: "Save", required: false },
  block: { title: "Mark this task blocked", label: "What is in the way?", submit: "Save", required: true },
  skip: { title: "Skip this task", label: "Why is it skipped?", submit: "Save", required: true }
};

export interface HrChecklistNoteDialogProps {
  /** null = closed. */
  mode: ChecklistNoteMode | null;
  taskTitle: string;
  /** Resolves null on success (the dialog closes), else the message to show. */
  onSubmit: (note: string) => Promise<string | null>;
  onClose: () => void;
}

export function HrChecklistNoteDialog({ mode, taskTitle, onSubmit, onClose }: Readonly<HrChecklistNoteDialogProps>) {
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);
  const base = useId();
  const t = mode ? TEXT[mode] : TEXT.done;
  const trimmed = note.trim();

  const close = () => {
    setNote("");
    setProblem(null);
    onClose();
  };

  const submit = async () => {
    if (!mode || inFlight.current) return;
    if ((t.required || trimmed !== "") && !noteValid(note)) {
      setProblem(`Enter a note of 3 to ${HR_CHECKLIST_NOTE_MAX} characters.`);
      return;
    }
    setProblem(null);
    inFlight.current = true;
    setSending(true);
    try {
      const failure = await onSubmit(trimmed);
      if (failure) setProblem(failure);
      else close();
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  const helpId = `${base}-help`;
  const errId = `${base}-error`;
  return (
    <Dialog open={mode !== null} onOpenChange={(open) => !open && !sending && close()}>
      <DialogContent className="min-w-0 sm:max-w-md">
        <DialogHeader className="border-b border-border pb-3">
          <DialogTitle>{t.title}</DialogTitle>
          <DialogDescription className="break-words">{taskTitle}</DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            runInBackground(submit());
          }}
        >
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor={`${base}-note`} className={t.required ? REQUIRED_LABEL_CLASS : undefined}>{t.label}</Label>
            <Textarea
              id={`${base}-note`}
              aria-required={t.required ? "true" : undefined}
              rows={3}
              maxLength={HR_CHECKLIST_NOTE_MAX}
              value={note}
              aria-describedby={problem ? `${helpId} ${errId}` : helpId}
              aria-invalid={problem ? true : undefined}
              onChange={(e) => setNote(e.target.value)}
            />
            <div className="flex flex-wrap items-start justify-between gap-2">
              <p id={helpId} className="text-xs text-muted-foreground">
                {HR_CHECKLIST_NOTE_HELP}
              </p>
              <p className="text-xs text-muted-foreground" aria-live="polite">
                {trimmed.length} / {HR_CHECKLIST_NOTE_MAX}
              </p>
            </div>
          </div>
          {problem && (
            <p id={errId} role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending} onClick={close}>
              Cancel
            </Button>
            <Button type="submit" className="min-h-[44px]" disabled={sending}>
              {sending ? "Saving..." : t.submit}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
