/**
 * What is half typed on the open ticket. Held by the sheet, which stays when the width crosses the desktop size and the whole page under it is
 * swapped; emptied when another ticket, or none, is open.
 */
import { useState, type Dispatch, type SetStateAction } from "react";
import type { TicketLinkType } from "../../../services/api";

const empty = () => ({
  body: "",
  assignTo: "",
  newStep: "",
  link: { targetKey: "", type: "RELATES" as TicketLinkType },
  document: "",
  branch: { repository: "", branch: "", prUrl: "" },
  pickerRepo: "",
  files: [] as File[],
  /** Custom fields typed but not saved yet, by field key. */
  customFields: {} as Record<string, string>
});

export type TicketDraftValues = ReturnType<typeof empty>;

export interface TicketDrafts {
  values: TicketDraftValues;
  field: <K extends keyof TicketDraftValues>(key: K) => [TicketDraftValues[K], Dispatch<SetStateAction<TicketDraftValues[K]>>];
}

export function useTicketDrafts(ticketId: string | null): TicketDrafts {
  const [held, setHeld] = useState(() => ({ ticketId, values: empty() }));
  const stale = held.ticketId !== ticketId;
  if (stale) setHeld({ ticketId, values: empty() });
  const values = stale ? empty() : held.values;
  return {
    values,
    field: (key) => [
      values[key],
      (next) =>
        setHeld((h) => {
          // An answer that arrives after the ticket was left changes nothing.
          if (h.ticketId !== ticketId) return h;
          const value = typeof next === "function" ? (next as (old: typeof h.values[typeof key]) => typeof next)(h.values[key]) : next;
          return { ticketId, values: { ...h.values, [key]: value } };
        })
    ]
  };
}
