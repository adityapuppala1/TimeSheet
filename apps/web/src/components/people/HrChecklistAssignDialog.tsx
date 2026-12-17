/**
 * "Change owner" for one checklist task: search the HR directory, or Assign to me, or Return to the queue.
 * Plain text. The server refuses the subject on a non-employee task and an inactive person; its fixed message is shown.
 */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import type { HrChecklistTaskView } from "@timesheet/shared";
import { checklistServerMessage } from "../../lib/hr-checklists";
import { runInBackground } from "../../lib/run-in-background";
import { hrChecklistsApi, hrProfileApi } from "../../services/hr-api";
import { useAuthStore } from "../../store/auth";
import { PersonAvatar } from "../attendance/attendance-ui";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { toast } from "../ui/toaster";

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
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [picked, setPicked] = useState<{ id: string; name: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);

  useEffect(() => {
    const t = setTimeout(() => setTerm(search.trim()), 250);
    return () => clearTimeout(t);
  }, [search]);

  const open = task !== null;
  const people = useQuery({ queryKey: ["hr", "checklists", "assign-search", term], queryFn: () => hrProfileApi.directory({ search: term || undefined }), enabled: open, retry: false });
  const candidates = (people.data?.items ?? []).filter((p) => p.status === "ACTIVE" && p.id !== subjectId).slice(0, 8);

  const close = () => {
    setSearch("");
    setTerm("");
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
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor={`${base}-search`}>Find a person</Label>
            <Input id={`${base}-search`} type="search" autoComplete="off" value={search} aria-describedby={problem ? errId : undefined} onChange={(e) => setSearch(e.target.value)} />
          </div>
          {people.isError && <p className="text-sm text-destructive">Could not search people. Try again.</p>}
          {people.isLoading && <p className="text-sm text-muted-foreground">Searching...</p>}
          {people.data && candidates.length === 0 && <p className="text-sm text-muted-foreground">No active people found.</p>}
          {candidates.length > 0 && (
            <ul className="grid min-w-0 gap-1" aria-label="People">
              {candidates.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    aria-pressed={picked?.id === p.id}
                    className="focus-ring flex min-h-[44px] w-full min-w-0 items-center gap-2 rounded-md border border-border px-2 text-left text-sm aria-pressed:border-primary aria-pressed:bg-primary/10"
                    onClick={() => setPicked({ id: p.id, name: p.name })}
                  >
                    <PersonAvatar name={p.name} avatarUrl={p.avatarUrl} />
                    <span className="min-w-0 break-words">{p.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {problem && (
            <p id={errId} role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending} onClick={close}>
              Not yet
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
