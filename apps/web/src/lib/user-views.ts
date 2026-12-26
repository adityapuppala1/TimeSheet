/**
 * Everything on screen that shows a person's account, refreshed after User Management changes one.
 *
 * `["users"]` (the table, its pickers, the edit dialog's celebration fields) is AWAITED: a mutation
 * that returns this from `onSuccess` keeps its dialog open until the rows are fresh, so reopening
 * the person can't seed the form from the row as it was before the save. The other views are
 * refreshed in the background (the default 30s staleTime would otherwise serve them old).
 */
import type { QueryClient } from "@tanstack/react-query";
import { authApi } from "../services/api";
import { useAuthStore } from "../store/auth";
import { runInBackground } from "./run-in-background";

export const OTHER_USER_VIEW_KEYS = [
  ["hr", "people"],
  ["hr", "directory"],
  ["hr", "profile"],
  ["team"],
  ["projects"],
  ["project-assignments"],
  ["admin-summary"],
  ["attendance", "team"],
  ["attendance", "probation"],
  ["attendance", "wfh"],
  ["leave", "liability"]
] as const;

/** What the signed-in person may open, read again: after a change to themselves or to what the workspace has switched on. */
export async function refreshSignedInUser() {
  try {
    useAuthStore.getState().setUser(await authApi.me());
  } catch {
    // The header catches up on the next load; the change itself is saved.
  }
}

/** `changedIds` omitted = unknown who changed (bulk, CSV): the signed-in person is re-read too. */
export async function refreshUserViews(queryClient: QueryClient, changedIds?: readonly string[]): Promise<void> {
  for (const queryKey of OTHER_USER_VIEW_KEYS) runInBackground(queryClient.invalidateQueries({ queryKey }));
  const selfId = useAuthStore.getState().user?.id;
  if (selfId && (!changedIds || changedIds.includes(selfId))) runInBackground(refreshSignedInUser());
  await queryClient.invalidateQueries({ queryKey: ["users"] });
}
