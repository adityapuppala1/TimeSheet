/** The fixed limits on AI for people data. These are not settings. */
import { Ban } from "lucide-react";
import { Badge } from "../ui/badge";

/** Spec section 7.12. */
export const HR_AI_NEVER = [
  "Score, rank, shortlist or reject a candidate",
  "Suggest a performance rating, a promotion or pay",
  "Predict who will resign",
  "Read emotion, voice or video",
  "Read confidential cases, health details, bank details, ID numbers or pay",
  "Send a message or change a record without a person confirming"
] as const;

export function AiNeverList() {
  return (
    <div className="grid gap-2 rounded-lg border border-border bg-muted/20 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h5 className="text-sm font-semibold">AI never does this</h5>
        <Badge variant="secondary">Fixed</Badge>
      </div>
      <ul className="grid gap-1.5 md:grid-cols-2">
        {HR_AI_NEVER.map((line) => (
          <li key={line} className="flex min-w-0 items-start gap-2 text-xs leading-5">
            <Ban className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0">{line}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
