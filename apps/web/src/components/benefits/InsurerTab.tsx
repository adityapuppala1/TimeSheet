/** The monthly file for one plan's insurer: preview, close, download. Nothing is sent anywhere. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { useState } from "react";
import { HR_BENEFIT_CHANGE_LABELS, HR_BENEFIT_INSURER_HEADS, hrBenefitMonthSchema, type HrBenefitInsurerFileView, type HrBenefitInsurerPreview, type HrBenefitPlanRow } from "@timesheet/shared";
import { monthTitle } from "../../lib/hr-payroll";
import { longDay } from "../../lib/hr-requisitions";
import { localToday } from "../../lib/hr-training";
import { HR_BENEFITS_KEY, hrBenefitsApi } from "../../services/hr-benefits-api";
import { Load } from "../joining/joining-ui";
import { useHrWrite } from "../joining/use-hr-write";
import { HrConfirmDialog, HrField, HR_SELECT_CLASS, HrReadOnlyNote } from "../people/hr-org-ui";
import { HrEmptyState } from "../people/ui";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { toast } from "../ui/toaster";

export const INSURER_NOTE = "A preview and a download show family details. Each is recorded.";

export function InsurerTab({ plans }: Readonly<{ plans: HrBenefitPlanRow[] }>) {
  const [planId, setPlanId] = useState("");
  const plan = plans.find((p) => p.id === planId) ?? plans[0];
  if (!plan) return <HrEmptyState title="No plans yet" description="Add a plan first. Each plan has its own file." />;
  return (
    <div className="grid min-w-0 gap-4">
      <div className="grid min-w-0 gap-3 sm:max-w-md">
        <HrField label="Plan">
          {(p) => (
            <select {...p} className={HR_SELECT_CLASS} value={plan.id} onChange={(e) => setPlanId(e.target.value)}>
              {plans.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          )}
        </HrField>
      </div>
      <HrReadOnlyNote><span id="benefit-insurer-note">{INSURER_NOTE}</span></HrReadOnlyNote>
      <ForPlan key={plan.id} plan={plan} />
    </div>
  );
}

function ForPlan({ plan }: Readonly<{ plan: HrBenefitPlanRow }>) {
  const qc = useQueryClient();
  const key = [...HR_BENEFITS_KEY, "insurer", plan.id];
  const files = useQuery({ queryKey: key, queryFn: () => hrBenefitsApi.insurerFiles(plan.id), retry: false });
  // Only the form's first value: the server refuses a month that has not begun.
  const [month, setMonth] = useState(() => localToday().slice(0, 7));
  const [preview, setPreview] = useState<HrBenefitInsurerPreview | null>(null);
  const [asked, setAsked] = useState(false);
  // Kept in this component only: names and birth dates of families are not cached.
  const look = useHrWrite<HrBenefitInsurerPreview>("The preview could not be made. Try again.");
  const close = useHrWrite<{ files: HrBenefitInsurerFileView[] }>("The month was not closed. Try again.");
  const valid = hrBenefitMonthSchema.safeParse({ month }).success;
  const doClose = () => {
    setAsked(false);
    close.run(() => hrBenefitsApi.closeMonth(plan.id, month), (next) => {
      qc.setQueryData(key, next);
      setPreview(null);
      toast.success(`${monthTitle(month)} is closed.`);
    });
  };
  return (
    <div className="grid min-w-0 gap-4">
      <section aria-label="Next file" className="grid min-w-0 gap-3 rounded-xl border border-border bg-card p-3 shadow-xs sm:p-4">
        <h2 className="text-base font-semibold">Next file</h2>
        <div className="flex min-w-0 flex-wrap items-end gap-2">
          <div className="min-w-[10rem]">
            <HrField label="Month">{(p) => <Input {...p} type="month" value={month} onChange={(e) => { setMonth(e.target.value); setPreview(null); look.clear(); close.clear(); }} />}</HrField>
          </div>
          <Button variant="outline" className="min-h-[44px]" aria-describedby="benefit-insurer-note" disabled={!valid || look.pending} onClick={() => look.run(() => hrBenefitsApi.insurerPreview(plan.id, month), setPreview)}>{look.pending ? "Working..." : "Preview"}</Button>
        </div>
        {(look.problem || close.problem) && <p role="alert" className="text-sm text-destructive">{look.problem ?? close.problem}</p>}
        {preview && (
          <>
            <Preview preview={preview} />
            <Button className="min-h-[44px] justify-self-start" disabled={close.pending} onClick={() => setAsked(true)}>Close the month</Button>
          </>
        )}
      </section>
      {asked && <HrConfirmDialog open title={`Close ${monthTitle(month)} for ${plan.name}?`} body="A closed month can't be changed. A correction appears in the next file." action="Close the month" onConfirm={doClose} onClose={() => setAsked(false)} />}
      <section aria-label="Closed months" className="grid min-w-0 gap-2">
        <h2 className="text-sm font-semibold">Closed months</h2>
        <Load q={files} fallback="The files could not be loaded.">
          {({ files: all }) =>
            all.length === 0 ? (
              <p className="text-sm text-muted-foreground">None yet.</p>
            ) : (
              <ul className="grid min-w-0 grid-cols-1 divide-y divide-border rounded-xl border border-border bg-card shadow-xs">
                {all.map((f) => <Closed key={f.id} f={f} />)}
              </ul>
            )
          }
        </Load>
      </section>
    </div>
  );
}

const counts = (added: number, changed: number, removed: number) => `${added} added, ${changed} changed, ${removed} removed`;
function Preview({ preview }: Readonly<{ preview: HrBenefitInsurerPreview }>) {
  const of = (label: string) => preview.lines.filter((l) => l[0] === label).length;
  return (
    <div className="grid min-w-0 gap-2">
      <p role="status" className="text-sm font-medium">{`${monthTitle(preview.month)}: ${counts(of(HR_BENEFIT_CHANGE_LABELS.ADDED), of(HR_BENEFIT_CHANGE_LABELS.CHANGED), of(HR_BENEFIT_CHANGE_LABELS.REMOVED))}.`}</p>
      {preview.lines.length === 0 && <p className="text-sm text-muted-foreground">Nothing changed since the last closed month.</p>}
      <ul className="grid max-h-[24rem] min-w-0 divide-y divide-border overflow-y-auto rounded-lg border border-border" tabIndex={0} aria-label="Lines of the file">
        {preview.lines.map((line, i) => (
          <li key={i} className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-1 p-2 text-sm lg:grid-cols-5">
            {HR_BENEFIT_INSURER_HEADS.map((head, at) => (
              <span key={head} className="min-w-0 break-words"><span className="block text-xs text-muted-foreground">{head}</span>{line[at] || "None"}</span>
            ))}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Closed({ f }: Readonly<{ f: HrBenefitInsurerFileView }>) {
  const save = useHrWrite<void>("The file could not be downloaded. Try again.");
  return (
    <li className="flex min-w-0 flex-wrap items-center justify-between gap-2 p-3">
      <div className="min-w-0">
        <p className="text-sm font-semibold">{monthTitle(f.month)}</p>
        <p className="break-words text-sm text-muted-foreground">{`${counts(f.added, f.changed, f.removed)}. Closed by ${f.closedBy} on ${longDay(f.closedAt)}.`}</p>
        {f.erased > 0 && <p className="text-sm">{f.erased === 1 ? "1 line was emptied because the person was erased." : `${f.erased} lines were emptied because people were erased.`}</p>}
        {save.problem && <p role="alert" className="text-sm text-destructive">{save.problem}</p>}
      </div>
      <Button variant="outline" className="min-h-[44px]" aria-describedby="benefit-insurer-note" aria-label={`Download the file of ${monthTitle(f.month)}`} disabled={save.pending} onClick={() => save.run(() => hrBenefitsApi.downloadInsurer(f.id, f.month), () => undefined)}><Download className="mr-1.5 h-4 w-4" aria-hidden="true" />Download</Button>
    </li>
  );
}
