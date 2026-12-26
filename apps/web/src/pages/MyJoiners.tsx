/** /app/my-joiners: people I manage or am buddy to, with their plan. */
import { useQuery } from "@tanstack/react-query";
import { UserPlus } from "lucide-react";
import { useState } from "react";
import type { HrMyJoiners } from "@timesheet/shared";
import { Load } from "../components/joining/joining-ui";
import { PlanPanel } from "../components/joining/PlanPanel";
import { HR_CARD_CLASS } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader, revealProps } from "../components/people/ui";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { dayWithWeekday } from "../lib/hr-joining";
import { HR_JOINING_KEY, hrJoiningApi } from "../services/hr-joining-api";

export function MyJoinersPage() {
  const q = useQuery({ queryKey: [...HR_JOINING_KEY, "my-joiners"], queryFn: hrJoiningApi.myJoiners, retry: false });
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="My joiners" icon={UserPlus} description="People you manage or are a buddy to, joining soon or recently joined." />
      <Load q={q} fallback="Your joiners could not be loaded.">
        {(data) => <Joiners data={data} />}
      </Load>
    </div>
  );
}

function Joiners({ data }: Readonly<{ data: HrMyJoiners }>) {
  const [open, setOpen] = useState<string | null>(null);
  if (data.items.length === 0) return <HrEmptyState title="No joiners for you just now" description="When somebody who reports to you, or whom you buddy, is about to join, they show here." />;
  return (
    <ul className="grid min-w-0 grid-cols-1 gap-3">
      {data.items.map((p, i) => {
        const key = `${p.subject}-${p.id}`;
        return (
          <li key={key} {...revealProps(i, "grid min-w-0 gap-3")}>
            <div className={`${HR_CARD_CLASS} sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-center`}>
              <div className="min-w-0">
                <h2 className="break-words text-sm font-semibold">{p.name}</h2>
                <p className="break-words text-xs text-muted-foreground">{`${p.designation ?? "No designation"} · joins ${dayWithWeekday(p.joiningDate)}`}</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Badge variant="outline">{p.role === "MANAGER" ? "You manage" : "You are buddy"}</Badge>
                <Badge variant={p.planReady ? "success" : "warning"}>{p.planReady ? "Plan ready" : "No plan yet"}</Badge>
                {p.goalsOpen > 0 && <Badge variant="muted">{`${p.goalsOpen} goals open`}</Badge>}
              </div>
              <Button variant="outline" className="min-h-[44px]" aria-expanded={open === key} aria-label={`${open === key ? "Hide" : "Show"} the plan of ${p.name}`} onClick={() => setOpen(open === key ? null : key)}>
                {open === key ? "Hide plan" : "Plan"}
              </Button>
            </div>
            {open === key && <PlanPanel subject={p.subject} id={p.id} />}
          </li>
        );
      })}
    </ul>
  );
}
