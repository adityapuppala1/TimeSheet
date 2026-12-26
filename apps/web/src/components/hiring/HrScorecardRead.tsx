/** Submitted feedback, as written. No total, average or comparison, by design. */
import { HR_RATING_LABELS, HR_RECOMMENDATION_LABELS, type HrScorecardContent, type HrScorecardView } from "@timesheet/shared";
import { instantDay } from "../../lib/hr-interviews";
import { Badge } from "../ui/badge";

function Content({ c }: Readonly<{ c: HrScorecardContent }>) {
  return (
    <div className="grid min-w-0 gap-3">
      <ul className="grid min-w-0 gap-2">
        {c.skills.map((s) => (
          <li key={s.skill} className="min-w-0 border-b border-border pb-2 last:border-0">
            <p className="break-words text-sm font-medium">{s.skill}</p>
            <p className="text-xs text-muted-foreground">{s.rating === null ? "Not covered" : `${s.rating} of 5. ${HR_RATING_LABELS[s.rating]}`}</p>
            {s.evidence && <p className="whitespace-pre-wrap break-words text-sm">{s.evidence}</p>}
          </li>
        ))}
      </ul>
      {c.strengths && <p className="whitespace-pre-wrap break-words text-sm"><b>Strengths:</b> {c.strengths}</p>}
      {c.concerns && <p className="whitespace-pre-wrap break-words text-sm"><b>Concerns:</b> {c.concerns}</p>}
      <p className="text-sm"><b>Recommendation:</b> {HR_RECOMMENDATION_LABELS[c.recommendation]}</p>
      <p className="text-xs text-muted-foreground">{`Submitted on ${instantDay(c.submittedAt)}`}</p>
    </div>
  );
}

export function HrScorecardRead({ card }: Readonly<{ card: HrScorecardView }>) {
  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h3 className="min-w-0 break-words text-sm font-semibold">{`${card.round}: ${card.interviewer?.name ?? "A former colleague"}`}</h3>
        {card.beingCorrected && <Badge variant="warning">Being corrected</Badge>}
      </div>
      <Content c={card} />
      {card.earlier.map((e) => (
        <details key={e.submittedAt} className="min-w-0 rounded-lg border border-border p-3">
          <summary className="focus-ring min-h-[44px] cursor-pointer text-sm">{`Earlier version. Reopened by ${e.reopenedBy?.name ?? "HR"}: ${e.reopenedReason}`}</summary>
          <Content c={e} />
        </details>
      ))}
    </div>
  );
}
