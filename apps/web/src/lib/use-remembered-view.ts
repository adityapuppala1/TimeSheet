/**
 * A Cards / Table (/ Calendar) choice remembered in this browser, per person and per screen. Used by
 * Attendance → Team (Cards, Table) and the Celebrations page (Cards, Table, Calendar), so the toggles
 * behave the same. A screen passes the views it offers as `allowed`; a stored value outside it is ignored.
 *
 * localStorage, read after mount: a blocked or full storage leaves the default and never throws.
 */
import { useEffect, useState } from "react";

export type CardsOrTable = "cards" | "table";
export type CardsTableOrCalendar = CardsOrTable | "calendar";

export function useRememberedView<T extends string = CardsOrTable>(
  storageKey: string,
  fallback: T = "cards" as T,
  allowed: readonly T[] = ["cards", "table"] as unknown as readonly T[]
): [T, (v: T) => void] {
  const [view, setView] = useState<T>(fallback);
  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(storageKey);
      const match = allowed.find((a) => a === stored);
      if (match) setView(match);
    } catch {
      /* storage blocked: the default is fine */
    }
    // `allowed` is a constant list per screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey]);
  return [
    view,
    (v) => {
      setView(v);
      try {
        window.localStorage.setItem(storageKey, v);
      } catch {
        /* a preference we could not save is not worth an error */
      }
    }
  ];
}
