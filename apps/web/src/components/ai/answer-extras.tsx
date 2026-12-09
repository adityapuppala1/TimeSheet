import { Link } from "react-router";
import { X } from "lucide-react";
import type { AiAskExchangeRow, AskPageContext } from "../../services/api";
import { PAGE_CONTEXT_LABEL } from "../../lib/ask-ai-page-context";
import { clarifyChoices, followUpsFor, sourcesFor } from "../../lib/ask-ai-sources";

type Calls = AiAskExchangeRow["toolCalls"];

/** "Based on: Attendance · Tickets" - the screens the answer's tools read, linked. Nothing without tools. */
export function AnswerSources({ calls }: { calls: Calls }) {
  const sources = sourcesFor(calls);
  if (sources.length === 0) return null;
  return (
    <p className="flex min-w-0 flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
      <span>Based on:</span>
      {sources.map((source, i) => (
        <span key={source.to} className="inline-flex items-center gap-1">
          {i > 0 && <span aria-hidden>·</span>}
          <Link to={source.to} className="focus-ring rounded-sm underline underline-offset-2 hover:text-foreground">
            {source.label}
          </Link>
        </span>
      ))}
    </p>
  );
}

/** Up to three one-tap follow-ups, drawn from a static map and filtered by what this person can ask —
 *  or, when the answer was a clarifying question, its choices. `clarifyOnly` shows just the latter. */
export function FollowUpChips({ calls, allowed, onPick, clarifyOnly = false }: { calls: Calls; allowed: ReadonlySet<string>; onPick: (q: string) => void; clarifyOnly?: boolean }) {
  const choices = clarifyChoices(calls);
  const chips = clarifyOnly ? choices : followUpsFor(calls, allowed);
  if (chips.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label={choices.length > 0 ? "Choose one" : "Suggested follow-up questions"}>
      {chips.map((text) => (
        <button
          key={text}
          type="button"
          onClick={() => onPick(text)}
          className="focus-ring max-w-full rounded-full border border-border bg-card px-3 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground"
        >
          {text}
        </button>
      ))}
    </div>
  );
}

/** "This ticket ×" above the composer: the page the next question is about. Removing it sends the
 *  question without page context. The server still re-checks access before using it. */
export function PageContextChip({ context, onRemove }: { context: AskPageContext; onRemove: () => void }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-primary/40 bg-primary/5 py-0.5 pl-2.5 pr-1 text-xs text-foreground">
      <span>Asking about: {PAGE_CONTEXT_LABEL[context.kind]}</span>
      <button type="button" onClick={onRemove} aria-label="Remove page context" className="focus-ring grid h-5 w-5 place-items-center rounded-full text-muted-foreground hover:text-foreground">
        <X className="h-3 w-3" />
      </button>
    </span>
  );
}
