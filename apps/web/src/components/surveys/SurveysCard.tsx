/** The Home hint: a survey waits for an answer. Nothing when there is none, or the module is off. */
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, ClipboardList } from "lucide-react";
import { Link } from "react-router";
import { longDate } from "../../lib/local-moment";
import { useModuleAllowed } from "../../lib/module-access";
import { useHrmsStatus } from "../../lib/use-hrms";
import { HR_MY_SURVEYS_KEY, hrSurveysApi } from "../../services/hr-surveys-api";

export function SurveysCard() {
  const allowed = useModuleAllowed("surveys.answer");
  const on = useHrmsStatus()?.enabled.surveys === true;
  const mine = useQuery({ queryKey: HR_MY_SURVEYS_KEY, queryFn: hrSurveysApi.mine, enabled: allowed && on, staleTime: 5 * 60_000, retry: false });
  const waiting = (mine.data?.items ?? []).filter((s) => !s.answered);
  if (waiting.length === 0) return null;
  return (
    <section aria-label="Surveys" className="min-w-0 rounded-lg border bg-card p-3">
      <h2 className="mb-1 flex items-center gap-2 text-sm font-medium"><ClipboardList className="h-4 w-4 text-primary" aria-hidden="true" />HR asks for your answer</h2>
      <ul className="grid min-w-0 divide-y divide-border">
        {waiting.map((s) => (
          <li key={s.id} className="min-w-0">
            <Link to={`/app/surveys?open=${s.id}`} className="focus-ring flex min-h-[44px] min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded py-2 hover:underline">
              <span className="min-w-0 flex-1 basis-40 break-words text-sm font-medium">{s.title}</span>
              <span className="flex items-center gap-1 text-xs text-muted-foreground">{`Until ${longDate(s.closesAt)}`}<ArrowRight className="h-4 w-4" aria-hidden="true" /></span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
