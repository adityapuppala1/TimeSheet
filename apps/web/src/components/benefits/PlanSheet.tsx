/** One plan for the desk: its details, its dated costs and its documents. A cost is added, never edited. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { HR_BENEFIT_ALLOWANCE_KINDS, HR_BENEFIT_KIND_LABELS, HR_BENEFIT_LEVEL_LABELS, HR_BENEFIT_RELATION_LABELS, hrBenefitCostSchema, type HrBenefitCostView, type HrBenefitLevel, type HrBenefitPlans, type HrBenefitPlanView } from "@timesheet/shared";
import { fieldErrors } from "../../lib/hr-organisation";
import { longDay } from "../../lib/hr-requisitions";
import { money } from "../../lib/hr-support";
import { runInBackground } from "../../lib/run-in-background";
import { HR_BENEFITS_KEY, hrBenefitsApi } from "../../services/hr-benefits-api";
import { PlainText } from "../announcements/PlainText";
import { HrProblem } from "../hiring/HrConflict";
import { Facts, Load } from "../joining/joining-ui";
import { useHrWrite } from "../joining/use-hr-write";
import { HrConfirmDialog, HrField, HR_SELECT_CLASS, HrSheetForm } from "../people/hr-org-ui";
import { HrSheet } from "../people/ui";
import { FileField, SupportFiles } from "../support/support-ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { toast } from "../ui/toaster";
import { EMPLOYMENT_LABELS, PlanForm } from "./PlanForm";

export function PlanSheet({ id, options, currency, onClose }: Readonly<{ id: string; options: HrBenefitPlans["options"]; currency: string; onClose: () => void }>) {
  const q = useQuery({ queryKey: [...HR_BENEFITS_KEY, "plan", id], queryFn: () => hrBenefitsApi.plan(id), retry: false });
  return (
    <HrSheet open onOpenChange={(o) => !o && onClose()} title={q.data?.name ?? "Plan"} className="sm:w-[min(40rem,100vw)]">
      <Load q={q} fallback="The plan could not be loaded.">{(plan) => <Body plan={plan} options={options} currency={currency} />}</Load>
    </HrSheet>
  );
}

const names = (ids: readonly string[], all: ReadonlyArray<{ id: string; name: string }>) => ids.map((id) => all.find((o) => o.id === id)?.name ?? "Removed").join(", ");
function factsOf(p: HrBenefitPlanView, options: HrBenefitPlans["options"]): Array<readonly [string, string]> {
  const r = p.rules;
  const who = [
    r.departmentIds.length > 0 && `Departments: ${names(r.departmentIds, options.departments)}`,
    r.siteIds.length > 0 && `Sites: ${names(r.siteIds, options.sites)}`,
    r.gradeIds.length > 0 && `Grades: ${names(r.gradeIds, options.grades)}`,
    r.employmentTypes.length > 0 && r.employmentTypes.map((t) => EMPLOYMENT_LABELS[t]).join(", "),
    r.minServiceMonths > 0 && `${r.minServiceMonths} months of service`
  ].filter(Boolean);
  return [
    ["Kind", HR_BENEFIT_KIND_LABELS[p.kind]],
    ["Insurer or provider", p.insurer || "Not given"],
    ["Policy number", p.policyNumber || "Not given"],
    ["Covers", p.levels.map((l) => HR_BENEFIT_LEVEL_LABELS[l]).join(", ")],
    ...(p.relations.length > 0 ? ([["Family members", `${p.relations.map((x) => HR_BENEFIT_RELATION_LABELS[x]).join(", ")}; ${p.maxCovered} at most`]] as const) : []),
    ["Nominees", p.needsNominees ? "Needed" : "Not needed"],
    ["Who may choose it", who.length > 0 ? who.join("; ") : "Everybody"]
  ];
}

type Write = ReturnType<typeof useHrWrite<HrBenefitPlanView>>;
function Body({ plan, options, currency }: Readonly<{ plan: HrBenefitPlanView; options: HrBenefitPlans["options"]; currency: string }>) {
  const qc = useQueryClient();
  const [open, setOpen] = useState<"edit" | "cost" | "archive" | null>(null);
  const write = useHrWrite<HrBenefitPlanView>();
  const keep = (next: HrBenefitPlanView) => {
    qc.setQueryData([...HR_BENEFITS_KEY, "plan", plan.id], next);
    runInBackground(qc.invalidateQueries({ queryKey: [...HR_BENEFITS_KEY, "plans"] }));
  };
  const done = (said: string) => (next: HrBenefitPlanView) => {
    keep(next);
    setOpen(null);
    toast.success(said);
  };
  const reload = () => {
    write.clear();
    runInBackground(qc.invalidateQueries({ queryKey: HR_BENEFITS_KEY }));
  };
  const archive = (archived: boolean) => write.run(() => hrBenefitsApi.archivePlan(plan.id, plan.version, archived), done(archived ? "Archived." : "Back in use."));
  return (
    <div className="grid min-w-0 gap-4">
      {plan.archived && <div><Badge variant="muted">Archived</Badge></div>}
      {plan.summary && <PlainText text={plan.summary} />}
      <Facts rows={factsOf(plan, options)} />
      <div className="flex min-w-0 flex-wrap gap-2">
        <Button variant="outline" className="min-h-[44px]" onClick={() => setOpen("edit")}>Edit</Button>
        {plan.archived ? <Button variant="outline" className="min-h-[44px]" disabled={write.pending} onClick={() => archive(false)}>Use it again</Button> : <Button variant="ghost" className="min-h-[44px]" disabled={write.pending} onClick={() => setOpen("archive")}>Archive</Button>}
      </div>
      <HrProblem text={write.problem} onReload={write.conflict ? reload : undefined} />
      <Costs plan={plan} write={write} onAdd={() => setOpen("cost")} onDone={done("Removed.")} />
      <Documents plan={plan} write={write} onDone={done("Saved.")} onRemoved={reload} />
      {open === "edit" && <PlanForm item={plan} options={options} onClose={() => setOpen(null)} onSaved={done("Saved.")} />}
      {open === "cost" && <CostForm plan={plan} currency={currency} onClose={() => setOpen(null)} onSaved={done("Cost added.")} />}
      {open === "archive" && <HrConfirmDialog open title="Archive this plan?" body="Nobody new can choose it, and waiting choices of it can't be approved. People who have it keep it." action="Archive" onConfirm={() => { setOpen(null); archive(true); }} onClose={() => setOpen(null)} />}
    </div>
  );
}

function Costs({ plan, write, onAdd, onDone }: Readonly<{ plan: HrBenefitPlanView; write: Write; onAdd: () => void; onDone: (next: HrBenefitPlanView) => void }>) {
  const [removing, setRemoving] = useState<HrBenefitCostView | null>(null);
  return (
    <section aria-label="Costs" className="grid min-w-0 gap-2 border-t border-border pt-4">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Costs, a month</h3>
        <Button variant="outline" className="min-h-[44px]" onClick={onAdd}>Add a cost</Button>
      </div>
      {plan.costs.length === 0 && <p className="text-sm text-muted-foreground">None yet. A plan without a cost can't be chosen.</p>}
      <ul className="grid min-w-0 divide-y divide-border">
        {plan.costs.map((c) => (
          <li key={c.id} className="grid min-w-0 gap-1 py-2">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <p className="min-w-0 break-words text-sm font-medium">{`${HR_BENEFIT_LEVEL_LABELS[c.level]}, from ${longDay(c.validFrom)}`}</p>
              {c.removable && <Button variant="ghost" className="min-h-[44px]" aria-label={`Remove the cost of ${HR_BENEFIT_LEVEL_LABELS[c.level]} from ${longDay(c.validFrom)}`} disabled={write.pending} onClick={() => setRemoving(c)}>Remove</Button>}
            </div>
            <p className="break-words text-sm text-muted-foreground">{[`Employee pays ${money(c.employee, c.currency)}`, `Company pays ${money(c.employer, c.currency)}`, ...(/[1-9]/.test(c.allowance) ? [`Allowance ${money(c.allowance, c.currency)}`] : [])].join(" · ")}</p>
          </li>
        ))}
      </ul>
      {removing && <HrConfirmDialog open title="Remove this cost?" body="It has not started. Choices already sent keep their amounts." action="Remove" onConfirm={() => { const c = removing; setRemoving(null); write.run(() => hrBenefitsApi.removeCost(plan.id, plan.version, c.id), onDone); }} onClose={() => setRemoving(null)} />}
    </section>
  );
}

function CostForm({ plan, currency, onClose, onSaved }: Readonly<{ plan: HrBenefitPlanView; currency: string; onClose: () => void; onSaved: (next: HrBenefitPlanView) => void }>) {
  const [d, setD] = useState({ level: plan.levels[0] ?? ("SELF" as HrBenefitLevel), validFrom: "", employee: "", employer: "", allowance: "0" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const write = useHrWrite<HrBenefitPlanView>("Could not add the cost. Try again.");
  const paysAllowance = HR_BENEFIT_ALLOWANCE_KINDS.includes(plan.kind);
  const submit = () => {
    const parsed = hrBenefitCostSchema.safeParse({ version: plan.version, ...d });
    setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
    if (!parsed.success) return write.setProblem("Check the marked fields.");
    write.run(() => hrBenefitsApi.addCost(plan.id, parsed.data), onSaved);
  };
  const amount = (label: string, key: "employee" | "employer" | "allowance") => (
    <HrField label={`${label} (${currency}, a month)`} required error={errors[key]}>{(p) => <Input {...p} inputMode="decimal" maxLength={13} value={d[key]} onChange={(e) => setD({ ...d, [key]: e.target.value })} />}</HrField>
  );
  return (
    <HrSheetForm title="Add a cost" description="A cost can't be edited later. To change it, add one with a later first day." onClose={onClose} onSubmit={submit} saving={write.pending} problem={write.problem} action="Add">
      <HrField label="Level" required>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={d.level} onChange={(e) => setD({ ...d, level: e.target.value as HrBenefitLevel })}>
            {plan.levels.map((l) => <option key={l} value={l}>{HR_BENEFIT_LEVEL_LABELS[l]}</option>)}
          </select>
        )}
      </HrField>
      <HrField label="From which day" required error={errors.validFrom}>{(p) => <Input {...p} type="date" value={d.validFrom} onChange={(e) => setD({ ...d, validFrom: e.target.value })} />}</HrField>
      {amount("Employee pays", "employee")}
      {amount("Company pays", "employer")}
      {paysAllowance && amount("Allowance paid to the employee", "allowance")}
    </HrSheetForm>
  );
}

function Documents({ plan, write, onDone, onRemoved }: Readonly<{ plan: HrBenefitPlanView; write: Write; onDone: (next: HrBenefitPlanView) => void; onRemoved: () => void }>) {
  const [files, setFiles] = useState<File[]>([]);
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null);
  const removal = useHrWrite<void>("Could not remove. Try again.");
  return (
    <section aria-label="Documents" className="grid min-w-0 gap-2 border-t border-border pt-4">
      <h3 className="text-sm font-semibold">Documents</h3>
      <p className="text-xs text-muted-foreground">Everybody the plan is open to can read them. Put nothing about a person in them.</p>
      <ul className="grid min-w-0 divide-y divide-border">
        {plan.files.map((f) => (
          <li key={f.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-1">
            <SupportFiles files={[f]} load={hrBenefitsApi.file} />
            <Button variant="ghost" className="min-h-[44px]" aria-label={`Remove ${f.name}`} disabled={removal.pending} onClick={() => setRemoving(f)}>Remove</Button>
          </li>
        ))}
      </ul>
      {removal.problem && <p role="alert" className="text-sm text-destructive">{removal.problem}</p>}
      <FileField files={files} onChange={setFiles} max={1} />
      {files[0] && <Button className="min-h-[44px] justify-self-start" disabled={write.pending} onClick={() => write.run(() => hrBenefitsApi.addPlanFile(plan.id, plan.version, files[0]!), (next) => { setFiles([]); onDone(next); })}>Add the document</Button>}
      {removing && <HrConfirmDialog open title={`Remove ${removing.name}?`} body="The file is deleted." action="Remove" onConfirm={() => { const f = removing; setRemoving(null); removal.run(() => hrBenefitsApi.removeFile(f.id), () => { toast.success("Removed."); onRemoved(); }); }} onClose={() => setRemoving(null)} />}
    </section>
  );
}
