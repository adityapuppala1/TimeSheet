/**
 * WHAT: whether the server can be reached, as the app's own health check sees it (components/BackendHealthGate.tsx), and whether the
 * chat page or a quiz somebody is taking is open: they say so themselves, keep what is written and send it later, so the "Can't reach the server"
 * overlay is not put over them.
 */
import { useSyncExternalStore } from "react";
import { create } from "zustand";
import type { BackendHealthLevel } from "../../hooks/use-backend-health";

export const useOutage = create<{ level: BackendHealthLevel; chatPageOpen: boolean; quizOpen: boolean }>(() => ({ level: "healthy", chatPageOpen: false, quizOpen: false }));

const listen = (changed: () => void) => {
  window.addEventListener("online", changed);
  window.addEventListener("offline", changed);
  return () => {
    window.removeEventListener("online", changed);
    window.removeEventListener("offline", changed);
  };
};

export function useOffline(): boolean {
  const unreachable = useOutage((s) => s.level !== "healthy");
  const noNetwork = useSyncExternalStore(listen, () => navigator.onLine === false);
  return unreachable || noNetwork;
}
