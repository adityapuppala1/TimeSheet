/** Where a checklist task of one's own is done, and which joining tasks Home asks a new joiner for. */
import type { HrMyChecklistTask } from "@timesheet/shared";

const MY_DOCUMENTS = "/app/profile?tab=documents";

/** The page where this task's document is uploaded; null when it needs none, has it already, or is about somebody else. */
export function myDocumentPath(item: HrMyChecklistTask, userId: string | undefined): string | null {
  const need = item.task.documentRequirement;
  return need && need.state !== "verified" && item.subject.id === userId ? MY_DOCUMENTS : null;
}

/** The person's own open joining tasks, in the server's order (overdue first, then by due date). */
export function myJoiningTasks(items: readonly HrMyChecklistTask[], userId: string | undefined): HrMyChecklistTask[] {
  return items.filter((i) => i.kind === "ONBOARDING" && i.subject.id === userId && i.task.status !== "DONE");
}
