/** /app/people/benefits: the desk. Choices to decide, plans, yearly windows and the insurer files. */
import { useQuery } from "@tanstack/react-query";
import { HeartPulse, Plus } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { AttentionTab } from "../components/benefits/AttentionTab";
import { ChoicesTab } from "../components/benefits/ChoicesTab";
import { InsurerTab } from "../components/benefits/InsurerTab";
import { PlanForm } from "../components/benefits/PlanForm";
import { PlansTab } from "../components/benefits/PlansTab";
import { WindowsTab } from "../components/benefits/WindowsTab";
import { Load } from "../components/joining/joining-ui";
import { HrPageHeader, HrTabsList } from "../components/people/ui";
import { Button } from "../components/ui/button";
import { Tabs, TabsContent, TabsTrigger } from "../components/ui/tabs";
import { runInBackground } from "../lib/run-in-background";
import { HR_BENEFITS_KEY, hrBenefitsApi } from "../services/hr-benefits-api";

const TABS = [["choices", "Choices"], ["attention", "Needs attention"], ["plans", "Plans"], ["windows", "Yearly windows"], ["insurer", "Insurer files"]] as const;

export function PeopleBenefitsPage() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.find(([key]) => key === params.get("tab"))?.[0] ?? "choices";
  const q = useQuery({ queryKey: [...HR_BENEFITS_KEY, "plans"], queryFn: hrBenefitsApi.plans, retry: false });
  const attention = useQuery({ queryKey: [...HR_BENEFITS_KEY, "attention"], queryFn: hrBenefitsApi.attention, retry: false });
  const waits = attention.data?.total ?? 0;
  const [adding, setAdding] = useState(false);
  const [plan, setPlan] = useState<string | null>(null);
  const go = (next: string) => setParams(next === "choices" ? {} : { tab: next }, { replace: true });
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader
        title="Benefits"
        icon={HeartPulse}
        description="Plans, who has what, and the insurer file."
        actions={q.data && <Button className="min-h-[44px]" onClick={() => setAdding(true)}><Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />New plan</Button>}
      />
      <Load q={q} fallback="Benefits could not be loaded.">
        {(data) => (
          <Tabs value={tab} onValueChange={go} className="grid min-w-0 gap-4">
            <HrTabsList className="h-auto w-full flex-wrap justify-start sm:w-fit">
              {TABS.map(([key, label]) => <TabsTrigger key={key} value={key} className="min-h-[44px]">{key === "attention" && waits > 0 ? `${label} (${waits})` : label}</TabsTrigger>)}
            </HrTabsList>
            {waits > 0 && tab !== "attention" && (
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/50 bg-warning/10 px-3 py-2">
                <p className="min-w-0 text-sm">{waits === 1 ? "1 person needs attention." : `${waits} people need attention.`}</p>
                <Button variant="outline" className="min-h-[44px]" onClick={() => go("attention")}>See the list</Button>
              </div>
            )}
            <TabsContent value="choices" className="mt-0 min-w-0"><ChoicesTab plans={data.plans} /></TabsContent>
            <TabsContent value="attention" className="mt-0 min-w-0"><AttentionTab q={attention} /></TabsContent>
            <TabsContent value="plans" className="mt-0 min-w-0"><PlansTab data={data} open={plan} onOpen={setPlan} /></TabsContent>
            <TabsContent value="windows" className="mt-0 min-w-0"><WindowsTab /></TabsContent>
            <TabsContent value="insurer" className="mt-0 min-w-0"><InsurerTab plans={data.plans} /></TabsContent>
          </Tabs>
        )}
      </Load>
      {adding && q.data && <PlanForm item={null} options={q.data.options} onClose={() => setAdding(false)} onSaved={(p) => { setAdding(false); runInBackground(q.refetch()); go("plans"); setPlan(p.id); }} />}
    </div>
  );
}
