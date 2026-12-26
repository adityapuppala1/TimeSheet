/** On a review: the courses of that period, for the person, their reviewer and HR. Nothing when there are none, or the module is off. */
import { useQuery } from "@tanstack/react-query";
import { trainingLine } from "../../lib/hr-training";
import { useHrmsStatus } from "../../lib/use-hrms";
import { HR_TRAINING_KEY, hrTrainingApi } from "../../services/hr-training-api";
import { PerfCard } from "../performance/HrPerfParts";
import { TrainingStateBadge } from "./TrainingParts";

export function EntryTraining({ entryId }: Readonly<{ entryId: string }>) {
  const on = useHrmsStatus()?.enabled?.training === true;
  const q = useQuery({ queryKey: [...HR_TRAINING_KEY, "entry", entryId], queryFn: () => hrTrainingApi.entry(entryId), enabled: on, retry: false });
  const items = q.data?.items ?? [];
  if (items.length === 0) return null;
  return (
    <PerfCard title="Training in this period">
      <ul className="grid min-w-0 divide-y divide-border">
        {items.map((r) => (
          <li key={r.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-2">
            <div className="min-w-0">
              <p className="break-words text-sm font-medium">{r.course.title}</p>
              <p className="break-words text-xs text-muted-foreground">{[trainingLine(r), r.goal && `Goal: ${r.goal.title}`].filter(Boolean).join(" · ")}</p>
            </div>
            <TrainingStateBadge state={r.state} />
          </li>
        ))}
      </ul>
    </PerfCard>
  );
}
