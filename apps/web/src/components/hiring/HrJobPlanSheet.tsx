/** One job's interview rounds. Read-only for someone who may not change them. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { hrJobInterviewPlanSchema, type HrJobInterviewPlanView } from "@timesheet/shared";
import { refusalCode } from "../../lib/hr-interviews";
import { fieldErrors } from "../../lib/hr-organisation";
import { serverMessage } from "../../lib/payroll";
import { refreshRecruiting } from "../../services/hr-hiring-api";
import { HR_INTERVIEWS_KEY, hrOffersApi } from "../../services/hr-offers-api";
import { HrLoadError } from "../people/hr-org-ui";
import { HrSheet } from "../people/ui";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { HrProblem } from "./HrConflict";
import { HrRoundsEditor } from "./HrRoundsEditor";

export const planKey = (jobId: string) => [...HR_INTERVIEWS_KEY, "plan", jobId] as const;

export function HrJobPlanSheet({ jobId, onClose }: Readonly<{ jobId: string; onClose: () => void }>) {
  const plan = useQuery({ queryKey: planKey(jobId), queryFn: () => hrOffersApi.plan(jobId), retry: false, refetchOnWindowFocus: false });
  return (
    <HrSheet open onOpenChange={(o) => !o && onClose()} title="Interview plan" description="The rounds of this job, in order. A change does not touch interviews already arranged.">
      {plan.isLoading && <Skeleton className="h-64 w-full" />}
      {plan.isError && <HrLoadError error={plan.error} fallback="The interview plan could not be loaded." onRetry={() => plan.refetch()} />}
      {plan.data && <PlanForm key={plan.data.seen} jobId={jobId} plan={plan.data} onClose={onClose} reload={() => plan.refetch()} />}
    </HrSheet>
  );
}

function PlanForm({ jobId, plan, onClose, reload }: Readonly<{ jobId: string; plan: HrJobInterviewPlanView; onClose: () => void; reload: () => Promise<unknown> }>) {
  const qc = useQueryClient();
  const [rounds, setRounds] = useState(plan.rounds);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const save = useMutation({
    mutationFn: (input: Parameters<typeof hrOffersApi.savePlan>[1]) => hrOffersApi.savePlan(jobId, input),
    onSuccess: () => {
      toast.success("Interview plan saved");
      refreshRecruiting(qc);
      onClose();
    },
    onError: (err: unknown) => {
      setStale(refusalCode(err) !== undefined && /CHANGED$/.test(refusalCode(err) ?? ""));
      setProblem(serverMessage(err, "Could not save the plan. Try again."));
    }
  });
  const submit = () => {
    setProblem(null);
    setStale(false);
    const parsed = hrJobInterviewPlanSchema.safeParse({ seen: plan.seen, rounds });
    if (parsed.success) {
      setErrors({});
      save.mutate(parsed.data);
      return;
    }
    const found = Object.entries(fieldErrors(parsed.error.issues)).map(([k, v]) => [k.replace(/^rounds\.?/, ""), v]);
    setErrors(Object.fromEntries(found));
    setProblem("Check the rounds.");
  };
  return (
    <div className="grid min-w-0 gap-3">
      <HrRoundsEditor rounds={rounds} onChange={setRounds} errors={errors} used={plan.used} disabled={!plan.can.edit} />
      <HrProblem text={problem} onReload={stale ? () => void reload() : undefined} />
      {plan.can.edit && <Button className="min-h-[44px] justify-self-end" disabled={save.isPending} onClick={submit}>{save.isPending ? "Saving..." : "Save plan"}</Button>}
    </div>
  );
}
