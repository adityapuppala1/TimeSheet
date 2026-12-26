/**
 * "Change owner" for one checklist task: search the HR directory, or Assign to me, or Return to the queue.
 * Plain text. The server refuses the subject on a non-employee task and an inactive person; its fixed message is shown.
 */
import { useId, useRef, useState } from "react";
import type { HrChecklistTaskView } from "@timesheet/shared";
import { checklistServerMessage } from "../../lib/hr-checklists";
import { runInBackground } from "../../lib/run-in-background";
import { hrChecklistsApi } from "../../services/hr-api";
import { useAuthStore } from "../../store/auth";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { toast } from "../ui/toaster";
import { PersonPicker } from "./PersonPicker";

export interface HrChecklistAssignDialogProps {
  /** null = closed. */
  task: HrChecklistTaskView | null;
  /** The checklist's subject: never offered as an owner of their own non-employee task. */
  subjectId: string;
  onClose: () => void;
  /** Runs after a saved change (the parent refreshes its caches). */
  onSaved: () => Promise<void>;
}

export function HrChecklistAssignDialog({ task, subjectId, onClose, onSaved }: Readonly<HrChecklistAssignDialogProps>) {
  const selfId = useAuthStore((s) => s.user?.id);
  const base = useId();
  const [picked, setPicked] = useState<{ id: string; name: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);

  const open = task !== null;

  const close = () => {
    setPicked(null);
    setProblem(null);
    onClose();
  };

  const save = async (assigneeId: string | null) => {
    if (!task || inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setProblem(null);
    try {
      await hrChecklistsApi.edit(task.id, { assigneeId });
      toast.success(assigneeId === null ? "Returned to the queue." : "Owner changed.");
      await onSaved();
      close();
    } catch (err) {
      setProblem(checklistServerMessage(err, "Could not change the owner. Try again."));
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  const errId = `${base}-error`;
  const submitLabel = picked ? `Assign to ${picked.name}` : "Assign";
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !sending && close()}>
      <DialogContent className="max-h-[90dvh] min-w-0 overflow-y-auto sm:max-w-md">
        <DialogHeader className="border-b border-border pb-3">
          <DialogTitle>Change owner</DialogTitle>
          <DialogDescription className="break-words">{task?.title ?? ""}</DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (picked) runInBackground(save(picked.id));
          }}
        >
          <div className="flex flex-wrap gap-2">
            {selfId && selfId !== subjectId && (
              <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending} onClick={() => runInBackground(save(selfId))}>
                Assign to me
              </Button>
            )}
            {task?.ownerRole !== "EMPLOYEE" && (
              <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending} onClick={() => runInBackground(save(null))}>
                Return to the queue
              </Button>
            )}
          </div>
          <PersonPicker label="Find a person" value={picked} onChange={setPicked} excludeId={subjectId} showInitial inputId={`${base}-search`} errorId={errId} error={problem} />
          {problem && (
            <p id={errId} role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending} onClick={close}>
              Cancel
            </Button>
            <Button type="submit" className="min-h-[44px]" disabled={sending || !picked}>
              {sending ? "Saving..." : submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
