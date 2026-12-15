/**
 * Shared task actions for the checklist rows (My work card and the HR run page): one request at a time, a
 * fixed or server message on failure, and every cache a checklist action can change invalidated afterwards.
 * A 409 HR_CHECKLIST_TASK_CHANGED shows a plain message and refetches (the row then shows the new state).
 */
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { toast } from "../components/ui/toaster";
import { hrChecklistsApi } from "../services/hr-api";
import { HR_CHECKLIST_STALE_MESSAGE, checklistServerMessage, isTaskChangedError } from "./hr-checklists";

export type ChecklistNoteMode = "done" | "block" | "skip";
export type ChecklistRowAction = "complete" | "block" | "unblock" | "skip" | "reopen" | "assign" | "due";

const DONE: Record<string, string> = { complete: "Marked done.", block: "Marked blocked.", unblock: "Unblocked.", skip: "Skipped.", reopen: "Reopened." };

export function useChecklistTaskActions() {
  const qc = useQueryClient();
  const inFlight = useRef(false);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);

  const refresh = async () => {
    await Promise.all([qc.invalidateQueries({ queryKey: ["hr", "checklist-tasks"] }), qc.invalidateQueries({ queryKey: ["hr", "checklists"] })]);
  };

  /** Resolves null on success, else the message to show. A second call while one is running is ignored. */
  const run = async (action: "complete" | "block" | "unblock" | "skip" | "reopen", taskId: string, note?: string): Promise<string | null> => {
    if (inFlight.current) return null;
    inFlight.current = true;
    setBusyTaskId(taskId);
    try {
      if (action === "complete") await hrChecklistsApi.complete(taskId, note);
      else if (action === "block") await hrChecklistsApi.block(taskId, note ?? "");
      else if (action === "skip") await hrChecklistsApi.skip(taskId, note ?? "");
      else await hrChecklistsApi.reopen(taskId);
      toast.success(DONE[action]);
      await refresh();
      return null;
    } catch (err) {
      const changed = isTaskChangedError(err);
      const message = changed ? HR_CHECKLIST_STALE_MESSAGE : checklistServerMessage(err, "Could not update the task. Try again.");
      // The server's view is the truth: refetch on a stale 409, and on any 409 (the document gate, a closed run).
      if (changed || (err as { response?: { status?: number } } | null)?.response?.status === 409) await refresh();
      return message;
    } finally {
      inFlight.current = false;
      setBusyTaskId(null);
    }
  };

  return { run, busyTaskId, refresh };
}
