import { Link } from "react-router";
import type { AiAskExchangeRow } from "../../services/api";
import { followUpsFor, sourcesFor } from "../../lib/ask-ai-sources";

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

/** Up to three one-tap follow-ups, drawn from a static map and filtered by what this person can ask. */
export function FollowUpChips({ calls, allowed, onPick }: { calls: Calls; allowed: ReadonlySet<string>; onPick: (q: string) => void }) {
  const chips = followUpsFor(calls, allowed);
  if (chips.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label="Suggested follow-up questions">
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
