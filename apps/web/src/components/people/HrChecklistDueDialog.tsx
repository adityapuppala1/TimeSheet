/** "Change due date" for one checklist task: a date input. The server limits it to a year either side of the join date. */
import { useEffect, useId, useRef, useState } from "react";
import type { HrChecklistTaskView } from "@timesheet/shared";
import { checklistServerMessage } from "../../lib/hr-checklists";
import { runInBackground } from "../../lib/run-in-background";
import { hrChecklistsApi } from "../../services/hr-api";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { REQUIRED_LABEL_CLASS } from "../ui/form-section";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { toast } from "../ui/toaster";

/** Calendar-day arithmetic in UTC; never the browser clock or zone. */
export function shiftDay(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export interface HrChecklistDueDialogProps {
  /** null = closed. */
  task: HrChecklistTaskView | null;
  /** YYYY-MM-DD: the run's join date; the server accepts a date within 365 days of it. */
  anchorDate: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
}

export function HrChecklistDueDialog({ task, anchorDate, onClose, onSaved }: Readonly<HrChecklistDueDialogProps>) {
  const base = useId();
  const [date, setDate] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);

  useEffect(() => {
    setDate(task?.dueDate ?? "");
    setProblem(null);
  }, [task]);

  const close = () => {
    setProblem(null);
    onClose();
  };

  const submit = async () => {
    if (!task || inFlight.current) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      setProblem("Choose a date.");
      return;
    }
    inFlight.current = true;
    setSending(true);
    setProblem(null);
    try {
      await hrChecklistsApi.edit(task.id, { dueDate: date });
      toast.success("Due date changed.");
      await onSaved();
      close();
    } catch (err) {
      setProblem(checklistServerMessage(err, "Could not change the due date. Try again."));
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  const helpId = `${base}-help`;
  const errId = `${base}-error`;
  return (
    <Dialog open={task !== null} onOpenChange={(o) => !o && !sending && close()}>
      <DialogContent className="min-w-0 sm:max-w-md">
        <DialogHeader className="border-b border-border pb-3">
          <DialogTitle>Change due date</DialogTitle>
          <DialogDescription className="break-words">{task?.title ?? ""}</DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            runInBackground(submit());
          }}
        >
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor={`${base}-date`} className={REQUIRED_LABEL_CLASS}>New due date</Label>
            <Input id={`${base}-date`} type="date" required min={shiftDay(anchorDate, -365)} max={shiftDay(anchorDate, 365)} value={date} aria-describedby={problem ? `${helpId} ${errId}` : helpId} onChange={(e) => setDate(e.target.value)} />
            <p id={helpId} className="text-xs text-muted-foreground">
              Pick a date within a year of the join date. Later join-date changes keep this shift.
            </p>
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
              {sending ? "Saving..." : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
