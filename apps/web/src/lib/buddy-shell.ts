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
export const useBuddyShell = create<{ unread: number; mentions: number; requests: number; dockOpen: boolean; private: PrivateInShell | null; rulesLater: boolean }>(() => ({ unread: 0, mentions: 0, requests: 0, dockOpen: false, private: null, rulesLater: false }));

export function useBuddyStatus() {
  const signedIn = useAuthStore((s) => Boolean(s.user));
  return useQuery({ queryKey: BUDDY_STATUS_KEY, queryFn: buddyApi.status, enabled: signedIn, staleTime: 60_000, retry: false });
}

/** The rules of Buddy Chat are not accepted yet. SHOW: they stand in front of everything. LATER: this person only reads for now, so they stand where
 *  something is written. null: accepted. */
export function useRulesAsked(): "SHOW" | "LATER" | null {
  const asked = Boolean(useBuddyStatus().data?.askRules);
  const later = useBuddyShell((s) => s.rulesLater);
  if (!asked) return null;
  return later ? "LATER" : "SHOW";
}

/** There is something to show: chats to use, or old ones to read. */
export function useBuddyOn(): boolean {
  const { data } = useBuddyStatus();
  return Boolean(data && (data.available || data.readOnly));
}
