/** A waiting request to replace or remove a document: what was asked and when. Cancel is one of the card's actions. */
import { Clock } from "lucide-react";
import type { HrDocumentChangeRequest } from "@timesheet/shared";

const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });
const ASKED = { REPLACE: "replace this document with a new copy", REMOVE: "remove this document" } as const;

export function HrDocumentChangeNotice({ request, mode }: Readonly<{ request: HrDocumentChangeRequest; mode: "self" | "hr" }>) {
  const who = mode === "self" ? "You asked HR to" : "They asked HR to";
  return (
    <div className="flex min-w-0 items-start gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs">
      <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <p className="min-w-0 break-words">{`${who} ${ASKED[request.action]} on ${DAY.format(new Date(request.requestedAt))}. The current document stays until HR decides.`}</p>
    </div>
  );
}
