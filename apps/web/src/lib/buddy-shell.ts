/**
 * WHAT: the little of Buddy Chat that every page carries: whether it is on, the unread number, and whether the small window is open.
 * Everything else is loaded only when GET /buddy/status says available or readOnly.
 */
import { useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { BUDDY_STATUS_KEY, buddyApi } from "../services/buddy-api";
import { useAuthStore } from "../store/auth";

/** Private chat, for the menu. `waiting`: a dot, before it is open here. `unread`: counted on this device once it is. */
export interface PrivateInShell {
  waiting: boolean;
  unread: number;
}
/** `private` is null while Private chat is not there for this person. */
export const useBuddyShell = create<{ unread: number; mentions: number; requests: number; dockOpen: boolean; private: PrivateInShell | null }>(() => ({ unread: 0, mentions: 0, requests: 0, dockOpen: false, private: null }));

export function useBuddyStatus() {
  const signedIn = useAuthStore((s) => Boolean(s.user));
  return useQuery({ queryKey: BUDDY_STATUS_KEY, queryFn: buddyApi.status, enabled: signedIn, staleTime: 60_000, retry: false });
}

/** There is something to show: chats to use, or old ones to read. */
export function useBuddyOn(): boolean {
  const { data } = useBuddyStatus();
  return Boolean(data && (data.available || data.readOnly));
}
