/** Yearly windows: when everybody may choose, and from which day the cover counts. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState } from "react";
import { hrBenefitWindowSchema, type HrBenefitWindowInput, type HrBenefitWindowView } from "@timesheet/shared";
import { fieldErrors } from "../../lib/hr-organisation";
import { WINDOW_STATE_LABELS, WINDOW_TONES } from "../../lib/hr-benefits";
import { longDay } from "../../lib/hr-requisitions";
import { runInBackground } from "../../lib/run-in-background";
import { HR_BENEFITS_KEY, hrBenefitsApi } from "../../services/hr-benefits-api";
import { HrProblem } from "../hiring/HrConflict";
import { Load } from "../joining/joining-ui";
import { useHrWrite } from "../joining/use-hr-write";
import { HrConfirmDialog, HrField, HrSheetForm } from "../people/hr-org-ui";
import { HrEmptyState } from "../people/ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { toast } from "../ui/toaster";

type Windows = { windows: HrBenefitWindowView[] };
const KEY = [...HR_BENEFITS_KEY, "windows"];

export function WindowsTab() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: hrBenefitsApi.windows, retry: false });
  const [editing, setEditing] = useState<HrBenefitWindowView | "new" | null>(null);
  const [cancelling, setCancelling] = useState<HrBenefitWindowView | null>(null);
  const write = useHrWrite<Windows>();
  const keep = (said: string) => (next: Windows) => {
    qc.setQueryData(KEY, next);
    setEditing(null);
    toast.success(said);
  };
  return (
    <div className="grid min-w-0 gap-3">
      <Button className="min-h-[44px] justify-self-start" onClick={() => setEditing("new")}><Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />New window</Button>
      <HrProblem text={write.problem} onReload={write.conflict ? () => { write.clear(); runInBackground(qc.invalidateQueries({ queryKey: KEY })); } : undefined} />
      <Load q={q} fallback="The windows could not be loaded.">
        {({ windows }) =>
          windows.length === 0 ? (
            <HrEmptyState title="No yearly windows yet" description="Open one so that everybody can choose for the coming year." />
          ) : (
            <ul className="grid min-w-0 grid-cols-1 divide-y divide-border rounded-xl border border-border bg-card shadow-xs">
              {windows.map((w) => {
                const changeable = w.state === "PLANNED" || w.state === "OPEN";
                return (
                  <li key={w.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 p-3">
                    <div className="min-w-0">
                      <p className="break-words text-sm font-semibold">{w.name}</p>
                      <p className="break-words text-sm text-muted-foreground">{`Choose ${longDay(w.opensOn)} to ${longDay(w.closesOn)}. Cover from ${longDay(w.coverFrom)}.`}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      <Badge variant={WINDOW_TONES[w.state]}>{WINDOW_STATE_LABELS[w.state]}</Badge>
                      {changeable && <Button variant="ghost" className="min-h-[44px]" aria-label={`Edit ${w.name}`} onClick={() => setEditing(w)}>Edit</Button>}
                      {changeable && <Button variant="ghost" className="min-h-[44px]" aria-label={`Cancel ${w.name}`} disabled={write.pending} onClick={() => setCancelling(w)}>Cancel window</Button>}
                    </div>
                  </li>
                );
              })}
            </ul>
          )
        }
      </Load>
      {editing !== null && <WindowForm item={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={keep("Saved.")} />}
      {cancelling && <HrConfirmDialog open title={`Cancel ${cancelling.name}?`} body="Nobody can choose in it any more. Choices already sent stay and are decided as before." action="Cancel window" onConfirm={() => { const w = cancelling; setCancelling(null); write.run(() => hrBenefitsApi.cancelWindow(w.id, w.version), keep("Window cancelled.")); }} onClose={() => setCancelling(null)} />}
    </div>
  );
}

function WindowForm({ item, onClose, onSaved }: Readonly<{ item: HrBenefitWindowView | null; onClose: () => void; onSaved: (next: Windows) => void }>) {
  const [d, setD] = useState<HrBenefitWindowInput>(() => (item ? { name: item.name, opensOn: item.opensOn, closesOn: item.closesOn, coverFrom: item.coverFrom } : { name: "", opensOn: "", closesOn: "", coverFrom: "" }));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const write = useHrWrite<Windows>("Could not save. Try again.");
  // People have chosen with that first day of cover, so only the name and the last day can change.
  const open = item?.state === "OPEN";
  const submit = () => {
    const parsed = hrBenefitWindowSchema.safeParse(d);
    setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
    if (!parsed.success) return write.setProblem("Check the marked fields.");
    write.run(() => (item ? hrBenefitsApi.saveWindow(item.id, item.version, parsed.data) : hrBenefitsApi.createWindow(parsed.data)), onSaved);
  };
  const day = (label: string, key: "opensOn" | "closesOn" | "coverFrom", locked: boolean) => (
    <HrField label={label} required error={errors[key]}>{(p) => <Input {...p} type="date" disabled={locked} value={d[key]} onChange={(e) => setD({ ...d, [key]: e.target.value })} />}</HrField>
  );
  return (
    <HrSheetForm title={item ? "Edit window" : "New window"} description={open ? "This window is open: its name and last day can change." : undefined} onClose={onClose} onSubmit={submit} saving={write.pending} problem={write.problem}>
      <HrField label="Name" required error={errors.name}>{(p) => <Input {...p} maxLength={120} value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} />}</HrField>
      {day("First day to choose", "opensOn", open)}
      {day("Last day to choose", "closesOn", false)}
      {day("Cover starts", "coverFrom", open)}
    </HrSheetForm>
  );
}
