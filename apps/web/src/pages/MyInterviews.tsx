/** WHAT: /app/my-interviews. For anyone who was put on an interview: no HR role is needed. */
import { useQuery } from "@tanstack/react-query";
import { ClipboardCheck } from "lucide-react";
import { Link } from "react-router";
import { HR_INTERVIEW_STATE_LABELS, type HrInterviewView } from "@timesheet/shared";
import { HrLoadError, HR_CARD_CLASS } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader, revealProps } from "../components/people/ui";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Skeleton } from "../components/ui/skeleton";
import { whenText } from "../lib/hr-interviews";
import { HR_INTERVIEWS_KEY, hrOffersApi } from "../services/hr-offers-api";

export function MyInterviewsPage() {
  const mine = useQuery({ queryKey: [...HR_INTERVIEWS_KEY, "mine"], queryFn: hrOffersApi.mine, retry: false });
  const d = mine.data;
  const empty = d && d.toGive.length + d.upcoming.length + d.past.length === 0;
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="My interviews" icon={ClipboardCheck} description="Interviews you are on, and feedback you still owe." />
      {mine.isLoading && <Skeleton className="h-64 w-full" />}
      {mine.isError && <HrLoadError error={mine.error} fallback="Your interviews could not be loaded." onRetry={() => mine.refetch()} />}
      {empty && <HrEmptyState icon={ClipboardCheck} title="No interviews" description="When you are put on an interview it shows up here." />}
      {d && <Group title="Feedback to give" items={d.toGive} action="Give feedback" primary />}
      {d && <Group title="Coming up" items={d.upcoming} action="Open" />}
      {d && <Group title="Past 90 days" items={d.past} action="Open" />}
    </div>
  );
}

function Group({ title, items, action, primary = false }: Readonly<{ title: string; items: HrInterviewView[]; action: string; primary?: boolean }>) {
  if (items.length === 0) return null;
  return (
    <section aria-label={title} className="grid min-w-0 gap-2">
      <h2 className="text-sm font-semibold">{title}</h2>
      <ul className="grid min-w-0 grid-cols-1 gap-2">
        {items.map((i, at) => (
          <li key={i.id} {...revealProps(at, "min-w-0")}>
            <div className={`${HR_CARD_CLASS} sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center`}>
              <div className="min-w-0">
                <p className="break-words text-sm font-medium">{`${i.candidateName} · ${i.round.name}`}</p>
                <p className="break-words text-xs text-muted-foreground">{`${i.job.title} · ${whenText(i.startsAt, i.timeZone)}`}</p>
                {(i.state === "CANCELLED" || i.state === "NO_SHOW") && <Badge variant="muted">{HR_INTERVIEW_STATE_LABELS[i.state]}</Badge>}
              </div>
              <Button asChild variant={primary ? "default" : "outline"} className="min-h-[44px]">
                <Link to={`/app/my-interviews/${encodeURIComponent(i.id)}`} aria-label={`${action}: ${i.candidateName}, ${i.round.name}`}>{action}</Link>
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
