/** One position: its facts, approval progress and the actions the server allows. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import type { HrPositionAction, HrPositionView } from "@timesheet/shared";
import { EMPLOYMENT_TYPE_OPTIONS } from "../../lib/employment-type";
import { positionTag } from "../../lib/hr-positions";
import { longDay } from "../../lib/hr-requisitions";
import { serverMessage } from "../../lib/payroll";
import { HR_POSITIONS_KEY, hrPositionsApi, refreshHiring } from "../../services/hr-positions-api";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { HrConfirmDialog, HrLoadError } from "./hr-org-ui";
import { HrApprovalPanel } from "./HrApprovalPanel";
import { HrPositionSheet } from "./HrPositionSheet";
import { PersonPicker, type PickedPerson } from "./PersonPicker";
import { HrSheet } from "./ui";

interface Ask {
  title: string;
  body: string;
  action: string;
  run: () => Promise<unknown>;
}

const ACTIONS: Record<HrPositionAction, { label: string; body: string }> = {
  freeze: { label: "Freeze", body: "Nobody can hire for it until it is unfrozen." },
  unfreeze: { label: "Unfreeze", body: "It can be hired for again." },
  close: { label: "Close", body: "A closed position cannot be used again." }
};

export function HrPositionDetailSheet({ positionId, canHireHere, onClose }: Readonly<{ positionId: string; canHireHere: boolean; onClose: () => void }>) {
  const query = useQuery({ queryKey: [...HR_POSITIONS_KEY, "view", positionId], queryFn: () => hrPositionsApi.get(positionId), retry: false });
  const [editing, setEditing] = useState(false);
  const p = query.data;
  if (p && editing) return <HrPositionSheet position={p} canEditBudget={p.can.editBudget} onClose={() => setEditing(false)} />;
  return (
    <HrSheet open onOpenChange={(o) => !o && onClose()} title={p ? `${p.code}, ${p.title}` : "Position"}>
      {query.isLoading && <Skeleton className="h-48 w-full" />}
      {query.isError && <HrLoadError error={query.error} fallback="The position could not be loaded." onRetry={() => query.refetch()} />}
      {p && <Detail p={p} canHireHere={canHireHere} onEdit={() => setEditing(true)} />}
    </HrSheet>
  );
}

function Fact({ label, value }: Readonly<{ label: string; value: string }>) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="break-words text-sm font-medium">{value}</dd>
    </div>
  );
}

function Detail({ p, canHireHere, onEdit }: Readonly<{ p: HrPositionView; canHireHere: boolean; onEdit: () => void }>) {
  const qc = useQueryClient();
  const [ask, setAsk] = useState<Ask | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [assigning, setAssigning] = useState(false);
  const [holder, setHolder] = useState<PickedPerson | null>(null);
  const run = useMutation({
    mutationFn: (step: () => Promise<unknown>) => step(),
    onSuccess: () => {
      toast.success("Saved");
      setProblem(null);
      setAssigning(false);
      setHolder(null);
    },
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not save. Try again.")),
    onSettled: () => refreshHiring(qc)
  });
  const tag = positionTag(p);
  const type = EMPLOYMENT_TYPE_OPTIONS.find(([v]) => v === p.employmentType)?.[1] ?? p.employmentType;
  const action = (name: HrPositionAction) => (
    <Button variant="outline" className="min-h-[44px]" disabled={run.isPending} onClick={() => setAsk({ title: `${ACTIONS[name].label} ${p.code}?`, body: ACTIONS[name].body, action: ACTIONS[name].label, run: () => hrPositionsApi.act(p.id, name) })}>
      {ACTIONS[name].label}
    </Button>
  );
  return (
    <div className="grid min-w-0 gap-4">
      <p><Badge variant={tag.variant}>{tag.label}</Badge></p>
      <dl className="grid min-w-0 grid-cols-2 gap-3">
        <Fact label="Department" value={p.department.name} />
        <Fact label="Designation" value={p.designation.name} />
        <Fact label="Grade" value={p.grade?.name ?? "None"} />
        <Fact label="Site" value={p.site?.name ?? "None"} />
        <Fact label="Holder" value={p.holder?.name ?? "None"} />
        <Fact label="Employment type" value={type} />
        <Fact label="Budgeted" value={p.budgeted ? "Yes" : "No"} />
        <Fact label="Reports to" value={p.reportsTo ? `${p.reportsTo.code}, ${p.reportsTo.holder?.name ?? p.reportsTo.title}` : "Nobody"} />
        {p.targetDate && <Fact label="Target date" value={longDay(p.targetDate)} />}
        {p.replacementFor && <Fact label="Replaces" value={p.replacementFor.name} />}
      </dl>
      <div className="min-w-0">
        <h3 className="text-xs text-muted-foreground">Why it is needed</h3>
        <p className="whitespace-pre-wrap break-words text-sm">{p.reason}</p>
      </div>
      {p.requisition && (
        <Link to={`/app/hiring/requisitions/${encodeURIComponent(p.requisition.id)}`} className="focus-ring inline-flex min-h-[44px] w-fit items-center text-sm font-medium text-primary underline-offset-4 hover:underline">
          {`Open hiring request ${p.requisition.code}`}
        </Link>
      )}
      <div className="flex min-w-0 flex-wrap gap-2">
        {p.can.submit && (
          <Button className="min-h-[44px]" disabled={run.isPending} onClick={() => run.mutate(() => hrPositionsApi.submit(p.id))}>Submit for approval</Button>
        )}
        {canHireHere && p.can.raiseRequisition && (
          <Button asChild className="min-h-[44px]">
            <Link to={`/app/hiring/requisitions/new?positionId=${encodeURIComponent(p.id)}`}>Hire</Link>
          </Button>
        )}
        {p.can.edit && <Button variant="outline" className="min-h-[44px]" onClick={onEdit}>Edit</Button>}
        {p.can.assign && <Button variant="outline" className="min-h-[44px]" onClick={() => setAssigning(true)}>Assign holder</Button>}
        {p.approval?.can.withdraw && (
          <Button variant="outline" className="min-h-[44px]" disabled={run.isPending} onClick={() => run.mutate(() => hrPositionsApi.withdraw(p.id))}>Withdraw</Button>
        )}
        {p.can.freeze && action("freeze")}
        {p.can.unfreeze && action("unfreeze")}
        {p.can.close && action("close")}
      </div>
      {assigning && (
        <div className="grid gap-2 rounded-lg border border-border p-3">
          <PersonPicker label="New holder" value={holder} onChange={setHolder} />
          <div className="flex flex-wrap gap-2">
            <Button className="min-h-[44px]" disabled={!holder || run.isPending} onClick={() => run.mutate(() => hrPositionsApi.setHolder(p.id, holder!.id))}>Save holder</Button>
            {p.holder && <Button variant="outline" className="min-h-[44px]" disabled={run.isPending} onClick={() => run.mutate(() => hrPositionsApi.setHolder(p.id, null))}>Remove holder</Button>}
            <Button variant="ghost" className="min-h-[44px]" onClick={() => setAssigning(false)}>Cancel</Button>
          </div>
        </div>
      )}
      {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      {p.approval && (
        <section aria-label="Approval" className="grid min-w-0 gap-2 border-t border-border pt-3">
          <h3 className="text-sm font-semibold">Approval</h3>
          <HrApprovalPanel approval={p.approval} />
        </section>
      )}
      <HrConfirmDialog
        open={ask !== null}
        title={ask?.title ?? ""}
        body={ask?.body ?? ""}
        action={ask?.action ?? ""}
        onClose={() => setAsk(null)}
        onConfirm={() => {
          if (ask) run.mutate(ask.run);
          setAsk(null);
        }}
      />
    </div>
  );
}
