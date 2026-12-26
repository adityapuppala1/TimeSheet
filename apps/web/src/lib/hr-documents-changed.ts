/** Every cached view a change to a document, or to a request about one, can make stale. One list, so no screen forgets one. */
import type { QueryClient } from "@tanstack/react-query";
import { runInBackground } from "./run-in-background";

const AREAS = ["documents", "document-storage", "documents-expiring", "approvals", "profile", "pre-joiners", "checklists", "checklist-tasks"] as const;

export function documentsChanged(qc: QueryClient): Promise<unknown> {
  return Promise.all(AREAS.map((area) => qc.invalidateQueries({ queryKey: ["hr", area] })));
}

export const statusOf = (error: unknown): number | undefined => (error as { response?: { status?: number } } | null)?.response?.status;

/** After a 409 the screen is out of date: fetch it again. Not awaited, so the refusal shows at once. */
export function refreshIfStale(qc: QueryClient, error: unknown): void {
  if (statusOf(error) === 409) runInBackground(documentsChanged(qc));
}
