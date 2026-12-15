/**
 * One person's probation checkpoints and reviews (HR's view, Organisation > Probation > Reviews). A submitted
 * review shows in full; "Write review" opens the manager's review dialog when the server says the caller may.
 * A manager's "end their employment" recommendation is shown to HR only; nothing here ends employment (D10).
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { HR_PROBATION_RECOMMENDATION_LABELS, permissions } from "@timesheet/shared";
import { hrExpiryDay } from "../../lib/hr-documents";
import { ratingText, reviewDueText, reviewTitle } from "../../lib/hr-probation";
import { runInBackground } from "../../lib/run-in-background";
import { useHrmsStatus } from "../../lib/use-hrms";
import { useAuthStore } from "../../store/auth";
import { hrProbationApi, hrProbationPersonKey } from "../../services/hr-api";
import { HrProbationReviewDialog, type HrProbationReviewTarget } from "../people/HrProbationReviewDialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";
import { Skeleton } from "../ui/skeleton";
import { CardError } from "./attendance-ui";
import { HrProbationTerminateDialog, type HrProbationTerminateTarget } from "./HrProbationTerminateDialog";

const TONE = { neutral: "outline", warning: "warning", danger: "destructive", success: "success", muted: "muted" } as const;
const SHEET = "min-w-0 max-md:left-0 max-md:top-0 max-md:h-dvh max-md:max-h-none max-md:w-full max-md:max-w-none max-md:translate-x-0 max-md:translate-y-0 max-md:rounded-none sm:max-w-xl";

export function ProbationReviewsDialog({ person, onClose }: Readonly<{ person: { userId: string; name: string } | null; onClose: () => void }>) {
  return (
    <Dialog open={person !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className={SHEET} data-testid="probation-reviews-dialog">
        {person && <ReviewsBody person={person} />}
      </DialogContent>
    </Dialog>
  );
}

function ReviewsBody({ person }: Readonly<{ person: { userId: string; name: string } }>) {
  const query = useQuery({ queryKey: hrProbationPersonKey(person.userId), queryFn: () => hrProbationApi.person(person.userId), retry: false });
  const [target, setTarget] = useState<HrProbationReviewTarget | null>(null);
  const [ending, setEnding] = useState<HrProbationTerminateTarget | null>(null);
  const status = useHrmsStatus();
  const held = useAuthStore((s) => s.user?.permissions);
  const data = query.data;
  const selfId = useAuthStore((s) => s.user?.id);
  const isSelf = selfId !== undefined && person.userId.toLowerCase() === selfId.toLowerCase();
  const canEnd = !isSelf && status?.enabled.offboarding === true && held?.includes(permissions.HR_MANAGE) === true;
  const recommended = data?.checkpoints.some((c) => c.review?.recommendation === "TERMINATE") === true;
  return (
    <>
      <DialogHeader>
        <DialogTitle className="break-words">Probation reviews for {person.name}</DialogTitle>
        <DialogDescription>Reviews are written by the manager. The recommendation is advice: HR decides.</DialogDescription>
      </DialogHeader>
      {query.isLoading && <Skeleton className="h-32 w-full" aria-busy="true" />}
      {query.isError && <CardError message="Reviews could not be loaded." onRetry={() => runInBackground(query.refetch())} />}
      {data && data.checkpoints.length === 0 && <p className="text-sm text-muted-foreground">No reviews are scheduled for this person.</p>}
      {data && (
        <ul className="grid min-w-0 gap-3">
          {data.checkpoints.map((c) => {
            const due = reviewDueText(c);
            const review = c.review;
            return (
              <li key={c.checkpointDays} className="min-w-0 rounded-md border border-border p-3">
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                  <p className="min-w-0 break-words text-sm font-medium">{reviewTitle(c.checkpointDays, c.final)}</p>
                  <Badge variant={TONE[due.tone]}>{due.text}</Badge>
                </div>
                {review && (
                  <div className="mt-2 grid min-w-0 gap-1 text-sm">
                    <p>
                      {ratingText(review.rating)} · {HR_PROBATION_RECOMMENDATION_LABELS[review.recommendation]}
                    </p>
                    {review.strengths && (
                      <p className="whitespace-pre-wrap break-words">
                        <span className="font-medium">What went well: </span>
                        {review.strengths}
                      </p>
                    )}
                    {review.improvements && (
                      <p className="whitespace-pre-wrap break-words">
                        <span className="font-medium">What needs to improve: </span>
                        {review.improvements}
                      </p>
                    )}
                    <p className="text-xs text-muted-foreground">
                      By {review.reviewer?.name ?? "a former manager"}, {hrExpiryDay(review.submittedAt)}
                    </p>
                  </div>
                )}
                {!review && data.can.submit && c.state !== "upcoming" && (
                  <Button size="sm" className="mt-2 min-h-[44px] sm:min-h-8" onClick={() => setTarget({ subject: data.subject, checkpointDays: c.checkpointDays, final: c.final })}>
                    Write review
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {data && canEnd && (
        <div className="grid min-w-0 gap-1 border-t border-border pt-3">
          <div>
            <Button
              variant={recommended ? "destructive" : "outline"}
              className="min-h-[44px]"
              onClick={() => setEnding({ userId: person.userId, name: person.name, recommended })}
            >
              End employment
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">{recommended ? "A review recommends ending employment. An HR admin decides." : "No review recommends this. An HR admin decides."}</p>
        </div>
      )}
      <HrProbationReviewDialog target={target} onClose={() => setTarget(null)} />
      <HrProbationTerminateDialog target={ending} onClose={() => setEnding(null)} />
    </>
  );
}
