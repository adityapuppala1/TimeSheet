/** The candidate page's "Offers" card: every offer of this application, preparing one, and the hiring manager's advice. */
import { useMutation, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { HR_OFFER_STATUS_LABELS, hrOfferAdviceSchema, type HrApplicationOffers } from "@timesheet/shared";
import { OFFER_STATUS_VARIANTS } from "../../lib/hr-offers";
import { longDay } from "../../lib/hr-requisitions";
import { serverMessage } from "../../lib/payroll";
import { refreshRecruiting } from "../../services/hr-hiring-api";
import { hrOffersApi } from "../../services/hr-offers-api";
import { HrField, HrLoadError, HrSheetForm } from "../people/hr-org-ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { HrCard } from "./HrCandidateCards";
import { HrProblem } from "./HrConflict";

export function HrOfferCard({ applicationId, data }: Readonly<{ applicationId: string; data: UseQueryResult<HrApplicationOffers> }>) {
  const [advising, setAdvising] = useState(false);
  const view = data.data;
  if (data.isLoading) return <Skeleton className="h-24 w-full" />;
  if (data.isError) return <HrLoadError error={data.error} fallback="The offers could not be loaded." onRetry={() => data.refetch()} />;
  if (!view || (view.items.length === 0 && !view.can.create && !view.can.advise)) return null;
  return (
    <HrCard title="Offer">
      {view.items.length === 0 && <p className="text-sm text-muted-foreground">No offer yet.</p>}
      <ul className="grid min-w-0 gap-1">
        {view.items.map((o) => (
          <li key={o.id} className="min-w-0">
            <Link to={`/app/hiring/offers/${encodeURIComponent(o.id)}`} className="focus-ring flex min-h-[44px] flex-wrap items-center justify-between gap-2 rounded-sm text-sm">
              <span className="min-w-0 break-words font-medium">{`${o.code} · ${o.designation}`}</span>
              <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {`Answer by ${longDay(o.expiresOn)}`}
                <Badge variant={OFFER_STATUS_VARIANTS[o.status]}>{HR_OFFER_STATUS_LABELS[o.status]}</Badge>
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {(view.can.create || view.can.advise) && (
        <div className="flex min-w-0 flex-wrap gap-2">
          {view.can.create && (
            <Button asChild className="min-h-[44px]">
              <Link to={`/app/hiring/offers/new?application=${encodeURIComponent(applicationId)}`}>Prepare offer</Link>
            </Button>
          )}
          {view.can.advise && <Button variant="outline" className="min-h-[44px]" onClick={() => setAdvising(true)}>Recommend an offer</Button>}
        </div>
      )}
      {advising && <AdviceSheet applicationId={applicationId} onClose={() => setAdvising(false)} />}
    </HrCard>
  );
}

function AdviceSheet({ applicationId, onClose }: Readonly<{ applicationId: string; onClose: () => void }>) {
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  const [problem, setProblem] = useState<string | null>(null);
  const send = useMutation({
    mutationFn: (value: string) => hrOffersApi.advise(applicationId, value),
    onSuccess: () => {
      toast.success("The recruiter has been told");
      refreshRecruiting(qc);
      onClose();
    },
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not send it. Try again."))
  });
  const submit = () => {
    setProblem(null);
    const parsed = hrOfferAdviceSchema.safeParse({ text });
    setError(parsed.success ? undefined : "Say what you recommend.");
    if (parsed.success) send.mutate(parsed.data.text);
  };
  return (
    <HrSheetForm title="Recommend an offer" description="The recruiter sees your note on the timeline and prepares the offer." onClose={onClose} onSubmit={submit} saving={send.isPending} problem={null} action="Send">
      <HrField label="Your recommendation" required error={error} help="Do not write pay here.">{(p) => <Textarea {...p} rows={4} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} />}</HrField>
      <HrProblem text={problem} />
    </HrSheetForm>
  );
}
