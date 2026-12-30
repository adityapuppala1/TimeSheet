/** The plans the company offers. */
import { useState } from "react";
import { HR_BENEFIT_KIND_LABELS, type HrBenefitPlanRow, type HrBenefitPlans } from "@timesheet/shared";
import { HrEmptyState } from "../people/ui";
import { Badge } from "../ui/badge";
import { Switch } from "../ui/switch";
import { PlanSheet } from "./PlanSheet";

const ROW = "grid min-w-0 grid-cols-1 items-center gap-x-4 gap-y-1 p-3 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)_minmax(0,2fr)_7rem_7rem]";

export function PlansTab({ data, open, onOpen }: Readonly<{ data: HrBenefitPlans; open: string | null; onOpen: (id: string | null) => void }>) {
  const [archived, setArchived] = useState(false);
  const { plans } = data;
  const shown = plans.filter((p) => archived || !p.archived);
  return (
    <div className="grid min-w-0 gap-3">
      {plans.some((p) => p.archived) && <label className="flex min-h-[44px] items-center gap-2 justify-self-start text-sm text-muted-foreground"><Switch checked={archived} onCheckedChange={setArchived} />Show archived</label>}
      {plans.length === 0 && <HrEmptyState title="No plans yet" description="Add a plan, then its cost, then open a yearly window." />}
      {shown.length > 0 && (
        <div className="min-w-0 rounded-xl border border-border bg-card shadow-xs">
          <div aria-hidden="true" className={`${ROW} !hidden border-b border-border text-xs font-medium text-muted-foreground lg:!grid`}>
            <span>Plan</span><span>Kind</span><span>Insurer</span><span>Covered</span><span>Waiting</span>
          </div>
          <ul className="grid min-w-0 grid-cols-1 divide-y divide-border">{shown.map((p) => <Row key={p.id} p={p} onOpen={onOpen} />)}</ul>
        </div>
      )}
      {open && <PlanSheet key={open} id={open} options={data.options} currency={data.currency} onClose={() => onOpen(null)} />}
    </div>
  );
}

function Row({ p, onOpen }: Readonly<{ p: HrBenefitPlanRow; onOpen: (id: string) => void }>) {
  return (
    <li className={ROW}>
      <button type="button" className="focus-ring flex min-h-[44px] min-w-0 flex-wrap items-center gap-2 rounded text-left text-sm font-semibold hover:underline" onClick={() => onOpen(p.id)}>
        <span className="min-w-0 break-words">{p.name}</span>
        {p.archived && <Badge variant="muted">Archived</Badge>}
      </button>
      <p className="text-sm text-muted-foreground">{HR_BENEFIT_KIND_LABELS[p.kind]}</p>
      <p className="min-w-0 break-words text-sm text-muted-foreground">{p.insurer || "Not given"}</p>
      <p className="text-sm tabular-nums"><span className="text-muted-foreground lg:hidden">Covered: </span>{p.covered}</p>
      <div>{p.waiting > 0 ? <Badge variant="warning">{`${p.waiting} waiting`}</Badge> : <span className="hidden text-sm text-muted-foreground lg:inline">None</span>}</div>
    </li>
  );
}
