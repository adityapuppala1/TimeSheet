/** My profile: my own first week and goals after joining. Nothing is shown to somebody who has no plan. */
import { useQuery } from "@tanstack/react-query";
import { useHrmsStatus } from "../../lib/use-hrms";
import { hrExpiryDay } from "../../lib/hr-documents";
import { HR_JOINING_KEY, hrJoiningApi } from "../../services/hr-joining-api";
import { Panel } from "./joining-ui";
import { PlanWeek } from "./PlanPanel";

export function MyPlanCard() {
  const entitled = useHrmsStatus()?.entitled.onboarding === true;
  const q = useQuery({ queryKey: [...HR_JOINING_KEY, "my-plan"], queryFn: hrJoiningApi.myPlan, enabled: entitled, retry: false });
  const plan = q.data;
  if (!plan) return null;
  return (
    <Panel title="Your first weeks">
      {plan.buddy && <p className="break-words text-sm text-muted-foreground">{`Your buddy: ${plan.buddy.name}`}</p>}
      <PlanWeek plan={plan} />
      {(plan.goals?.length ?? 0) > 0 && (
        <ul className="grid gap-2">
          {plan.goals?.map((g) => (
            <li key={g.id} className="min-w-0 text-sm">
              <p className="break-words">{g.title}</p>
              <p className="text-xs text-muted-foreground">{`By day ${g.dueDay}, ${hrExpiryDay(g.dueOn)}${g.doneAt ? " · done" : ""}`}</p>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
