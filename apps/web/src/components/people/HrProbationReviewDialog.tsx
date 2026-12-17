/**
 * A manager's probation review (rating, what went well, what needs to improve, recommendation). The client
 * checks are the shared schema's, so the messages match the API's. A full-screen sheet below md.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import {
  HR_PROBATION_RATING_LABELS,
  HR_PROBATION_RECOMMENDATION_LABELS,
  HR_PROBATION_REVIEW_TEXT_MAX,
  hrProbationRecommendations,
  hrProbationReviewSubmitSchema,
  type HrPersonRef,
  type HrProbationRecommendation
} from "@timesheet/shared";
import { reviewTitle, probationServerMessage } from "../../lib/hr-probation";
import { runInBackground } from "../../lib/run-in-background";
import { hrProbationApi } from "../../services/hr-api";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";

export interface HrProbationReviewTarget {
  subject: HrPersonRef;
  checkpointDays: number;
  final: boolean;
}

const SHEET = "min-w-0 max-md:left-0 max-md:top-0 max-md:h-dvh max-md:max-h-none max-md:w-full max-md:max-w-none max-md:translate-x-0 max-md:translate-y-0 max-md:rounded-none sm:max-w-lg";
const RATINGS = [1, 2, 3, 4, 5] as const;

export function HrProbationReviewDialog({ target, onClose }: Readonly<{ target: HrProbationReviewTarget | null; onClose: () => void }>) {
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className={SHEET}>{target && <ReviewForm key={`${target.subject.id}:${target.checkpointDays}`} target={target} onClose={onClose} />}</DialogContent>
    </Dialog>
  );
}

function ReviewForm({ target, onClose }: Readonly<{ target: HrProbationReviewTarget; onClose: () => void }>) {
  const qc = useQueryClient();
  const base = useId();
  const [rating, setRating] = useState<number | null>(null);
  const [recommendation, setRecommendation] = useState<HrProbationRecommendation | null>(null);
  const [strengths, setStrengths] = useState("");
  const [improvements, setImprovements] = useState("");
  const [problems, setProblems] = useState<{ field: string; message: string } | null>(null);
  const [serverProblem, setServerProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);
  const improvementsRequired = recommendation === "EXTEND" || recommendation === "TERMINATE";

  const submit = async () => {
    if (inFlight.current) return;
    setServerProblem(null);
    const parsed = hrProbationReviewSubmitSchema.safeParse({ checkpointDays: target.checkpointDays, rating, recommendation, strengths, improvements });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      setProblems({ field: String(issue.path[0] ?? "form"), message: issue.message });
      return;
    }
    setProblems(null);
    inFlight.current = true;
    setSending(true);
    try {
      await hrProbationApi.submitReview(target.subject.id, parsed.data);
      toast.success("Review sent to HR");
      await Promise.all([qc.invalidateQueries({ queryKey: ["hr", "probation"] }), qc.invalidateQueries({ queryKey: ["attendance", "probation"] })]);
      onClose();
    } catch (err) {
      setServerProblem(probationServerMessage(err));
      runInBackground(qc.invalidateQueries({ queryKey: ["hr", "probation"] }));
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  const fieldError = (field: string) => (problems?.field === field ? problems.message : null);
  return (
    <>
      <DialogHeader>
        <DialogTitle>{reviewTitle(target.checkpointDays, target.final)}</DialogTitle>
        <DialogDescription className="break-words">For {target.subject.name}</DialogDescription>
      </DialogHeader>
      <form
        className="grid min-w-0 gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          runInBackground(submit());
        }}
      >
        <fieldset className="grid min-w-0 gap-1.5">
          <legend className="text-sm font-medium">Rating *</legend>
          <div role="radiogroup" aria-describedby={fieldError("rating") ? `${base}-rating-err` : undefined} aria-invalid={Boolean(fieldError("rating"))} className="grid min-w-0 gap-1">
            {RATINGS.map((n) => (
              <label key={n} className="flex min-h-[44px] min-w-0 cursor-pointer items-center gap-2 rounded-xl border border-border bg-card px-3 text-sm transition-colors hover:bg-primary/5 has-[:checked]:border-primary/50 has-[:checked]:bg-primary/5">
                <input type="radio" name={`${base}-rating`} value={n} checked={rating === n} onChange={() => setRating(n)} />
                <span className="min-w-0 break-words">{HR_PROBATION_RATING_LABELS[n]}</span>
              </label>
            ))}
          </div>
          {fieldError("rating") && <p id={`${base}-rating-err`} role="alert" className="text-sm text-destructive">{fieldError("rating")}</p>}
        </fieldset>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${base}-strengths`}>What went well (optional)</Label>
          <Textarea id={`${base}-strengths`} aria-invalid={Boolean(fieldError("strengths"))} aria-describedby={fieldError("strengths") ? `${base}-strengths-err` : undefined} rows={3} maxLength={HR_PROBATION_REVIEW_TEXT_MAX} value={strengths} onChange={(e) => setStrengths(e.target.value)} />
          {fieldError("strengths") && <p id={`${base}-strengths-err`} role="alert" className="text-sm text-destructive">{fieldError("strengths")}</p>}
        </div>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${base}-improvements`}>{improvementsRequired ? "What needs to improve" : "What needs to improve (optional)"}</Label>
          <Textarea id={`${base}-improvements`} aria-invalid={Boolean(fieldError("improvements"))} aria-describedby={fieldError("improvements") ? `${base}-improvements-err` : undefined} rows={3} maxLength={HR_PROBATION_REVIEW_TEXT_MAX} value={improvements} onChange={(e) => setImprovements(e.target.value)} />
          {fieldError("improvements") && <p id={`${base}-improvements-err`} role="alert" className="text-sm text-destructive">{fieldError("improvements")}</p>}
        </div>
        <fieldset className="grid min-w-0 gap-1.5">
          <legend className="text-sm font-medium">Your recommendation *</legend>
          <div role="radiogroup" aria-describedby={fieldError("recommendation") ? `${base}-rec-err` : undefined} aria-invalid={Boolean(fieldError("recommendation"))} className="grid min-w-0 gap-1">
            {hrProbationRecommendations.map((r) => (
              <label key={r} className="flex min-h-[44px] min-w-0 cursor-pointer items-center gap-2 rounded-xl border border-border bg-card px-3 text-sm transition-colors hover:bg-primary/5 has-[:checked]:border-primary/50 has-[:checked]:bg-primary/5">
                <input type="radio" name={`${base}-rec`} value={r} checked={recommendation === r} onChange={() => setRecommendation(r)} />
                <span className="min-w-0 break-words">{HR_PROBATION_RECOMMENDATION_LABELS[r]}</span>
              </label>
            ))}
          </div>
          {fieldError("recommendation") && <p id={`${base}-rec-err`} role="alert" className="text-sm text-destructive">{fieldError("recommendation")}</p>}
        </fieldset>
        <p className="break-words text-xs text-muted-foreground">HR reads this. {target.subject.name} doesn't see it in TimeSphere; talk it through with them.</p>
        {serverProblem && <p role="alert" className="text-sm text-destructive">{serverProblem}</p>}
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending} onClick={onClose}>
            Not yet
          </Button>
          <Button type="submit" className="min-h-[44px]" disabled={sending}>
            {sending ? "Sending..." : "Submit review"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
