/**
 * What a person chose for their menu, kept in this browser under their own id: the pages they pinned, and whether they want the
 * full menu instead of the short one. The sidebar, the drawer and "All pages" read the same values and change together.
 */
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useAuthStore } from "../store/auth";
import { parsePins, togglePin } from "./daily-nav";

const listeners = new Set<() => void>();
/** What was chosen in this visit, so a browser that stores nothing (private mode) still follows the choice. */
const kept = new Map<string, string>();

function read(key: string): string | null {
  const now = kept.get(key);
  if (now !== undefined) return now;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
    kept.delete(key);
  } catch {
    kept.set(key, value);
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Another tab of the same browser.
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

export function useMenuChoice() {
  const id = useAuthStore((s) => s.user?.id ?? "");
  const pinsKey = `ts.sidebar.pins.${id}`;
  const fullKey = `ts.sidebar.full.${id}`;
  const rawPins = useSyncExternalStore(subscribe, () => read(pinsKey));
  const full = useSyncExternalStore(subscribe, () => read(fullKey)) === "1";
  const pins = useMemo(() => parsePins(rawPins), [rawPins]);
  const pin = useCallback((to: string) => write(pinsKey, JSON.stringify(togglePin(parsePins(read(pinsKey)), to))), [pinsKey]);
  const setFull = useCallback((value: boolean) => write(fullKey, value ? "1" : "0"), [fullKey]);
  return { pins, pin, full, setFull };
}
