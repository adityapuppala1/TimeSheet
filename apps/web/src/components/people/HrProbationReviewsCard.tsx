/**
 * "Probation reviews" on My team: the reviews that are open or overdue for the viewer's reports. Renders nothing
 * with no items or while People (HR) core is off; a failed load shows the standard error state with Try again. Id `probation-reviews`; scrolls into view on
 * `#probation-reviews`.
 */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useHrmsStatus } from "../../lib/use-hrms";
import { reviewTitle } from "../../lib/hr-probation";
import { hrExpiryDay as hrDay } from "../../lib/hr-documents";
import { initialsFor } from "../../lib/identity-colors";
import { runInBackground } from "../../lib/run-in-background";
import { hrMyProbationReviewsKey, hrProbationApi } from "../../services/hr-api";
import { Avatar, AvatarFallback } from "../ui/avatar";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { revealProps } from "./ui";
import { HrProbationReviewDialog, type HrProbationReviewTarget } from "./HrProbationReviewDialog";

export function HrProbationReviewsCard() {
  const status = useHrmsStatus();
  const enabled = Boolean(status?.enabled.core);
  const query = useQuery({ queryKey: hrMyProbationReviewsKey, queryFn: hrProbationApi.myReviews, enabled });
  const [target, setTarget] = useState<HrProbationReviewTarget | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const scrolled = useRef(false);
  const items = query.data?.items ?? [];
  const failed = enabled && query.isError && !query.data;
  const visible = enabled && (items.length > 0 || failed);

  useEffect(() => {
    if (visible && !scrolled.current && globalThis.location?.hash === "#probation-reviews") {
      scrolled.current = true;
      ref.current?.scrollIntoView?.({ block: "start" });
    }
  }, [visible]);

  if (!visible) return null;
  return (
    <Card id="probation-reviews" ref={ref} className="rounded-xl shadow-xs">
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Probation reviews</CardTitle>
        <CardDescription>Reviews for people on probation in your team.</CardDescription>
      </CardHeader>
      <CardContent>
        {failed && (
          <div role="alert" className="grid min-w-0 gap-3 rounded-xl border border-destructive/40 p-4">
            <p className="text-sm text-destructive">We couldn't load the probation reviews.</p>
            <div>
              <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(query.refetch())}>
                Try again
              </Button>
            </div>
          </div>
        )}
        <ul className="grid min-w-0 gap-2">
          {items.map((item, i) => (
            <li key={`${item.subject.id}:${item.checkpointDays}`} {...revealProps(i, "flex min-w-0 flex-wrap items-center gap-3 rounded-xl border border-border bg-card p-3 transition-colors hover:bg-primary/5 focus-within:bg-primary/5")}>
              <Avatar className="h-9 w-9 shrink-0">
                <AvatarFallback>{initialsFor(item.subject.name)}</AvatarFallback>
              </Avatar>
              <div className="min-w-[10rem] flex-1">
                <p className="break-words text-sm font-medium">{item.subject.name}</p>
                <p className="break-words text-xs text-muted-foreground">
                  {reviewTitle(item.checkpointDays, item.final)} · Due {hrDay(item.dueOn)}
                </p>
              </div>
              <Badge variant={item.state === "overdue" ? "destructive" : "warning"}>{item.state === "overdue" ? "Overdue" : "Open"}</Badge>
              <Button size="sm" className="min-h-[44px]" onClick={() => setTarget({ subject: item.subject, checkpointDays: item.checkpointDays, final: item.final })}>
                Write review
              </Button>
            </li>
          ))}
        </ul>
      </CardContent>
      <HrProbationReviewDialog target={target} onClose={() => setTarget(null)} />
    </Card>
  );
}
