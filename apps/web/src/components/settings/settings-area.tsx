/** What a settings card may know about the area it stands in: areas stay on the page, hidden, after another one is opened. */
import { createContext, useContext, type ReactNode } from "react";

/** null: not in such an area. */
const Area = createContext<boolean | null>(null);

export function SettingsArea({ shown, children }: Readonly<{ shown: boolean; children: ReactNode }>) {
  return <Area.Provider value={shown}>{children}</Area.Provider>;
}

/** How often a query asks again: not at all in an area that is hidden. */
export const useAreaPoll = (ms: number): number | false => (useContext(Area) === false ? false : ms);

/** Whether a move that only changes the address's search leaves the card, and what was typed in it, on the page. */
export const useAreaStays = () => useContext(Area) !== null;
