/** HR settings, Expenses (hr:config; hr:view may read): currency, categories and limits, rules, rates and who pays. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Save, Trash2 } from "lucide-react";
import { useState } from "react";
import {
  HR_EXPENSE_LIMIT_LABELS,
  canChangeHrReachSettings,
  canConfigureHrms,
  canViewHrms,
  hrExpenseLimitTypes,
  hrExpenseSettingsInputSchema,
  type HrExpenseCategory,
  type HrExpenseLimitType,
  type HrExpenseSettingsInput,
  type HrExpenseSettingsView
} from "@timesheet/shared";
import { newItemId } from "../../lib/hr-hiring";
import { fieldErrors } from "../../lib/hr-organisation";
import { errorCode } from "../../lib/hr-support";
import { serverMessage } from "../../lib/payroll";
import { runInBackground } from "../../lib/run-in-background";
import { HR_EXPENSES_KEY, HR_EXPENSE_SETTINGS_KEY, hrExpensesApi } from "../../services/hr-expenses-api";
import { useAuthStore } from "../../store/auth";
import { SupportProblem } from "../support/support-ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { HrField, HrLoadError, HrReadOnlyNote, HR_CARD_CLASS, HR_SELECT_CLASS } from "./hr-org-ui";
import { PeopleList, Toggle } from "./HrSupportSettingsShared";
import { revealProps } from "./ui";

export function HrExpenseSettings({ readOnly }: Readonly<{ readOnly: boolean }>) {
  const user = useAuthStore((s) => s.user);
  const may = canConfigureHrms(user) || canViewHrms(user);
  const settings = useQuery({ queryKey: HR_EXPENSE_SETTINGS_KEY, queryFn: hrExpensesApi.settings, enabled: may, refetchOnWindowFocus: false, retry: false });
  if (!may) return <HrReadOnlyNote>Expense settings need the HR configuration permission.</HrReadOnlyNote>;
  if (settings.isLoading) return <Skeleton className="h-64 w-full" />;
  if (settings.isError || !settings.data) return <HrLoadError error={settings.error} fallback="The expense settings could not be loaded." onRetry={() => settings.refetch()} />;
  return <Editor key={settings.data.version} view={settings.data} readOnly={readOnly || !settings.data.canEdit} reload={() => settings.refetch()} />;
}

const toInput = (v: HrExpenseSettingsView): HrExpenseSettingsInput => ({
  version: v.version,
  currency: v.currency,
  categories: v.categories,
  receiptAbove: v.receiptAbove,
  windowDays: v.windowDays,
  lateRule: v.lateRule,
  fixedRates: v.fixedRates,
  payerIds: v.payerIds
});

function Editor({ view, readOnly, reload }: Readonly<{ view: HrExpenseSettingsView; readOnly: boolean; reload: () => Promise<unknown> }>) {
  const qc = useQueryClient();
  const [saved] = useState(() => toInput(view));
  const [d, setD] = useState(saved);
  const [names, setNames] = useState<Record<string, string>>(() => Object.fromEntries(view.people.map((p) => [p.id, p.name])));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const reachLocked = useAuthStore((s) => !canChangeHrReachSettings(s.user)) || readOnly;
  const [problem, setProblem] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const dirty = JSON.stringify(d) !== JSON.stringify(saved);
  const patch = (index: number, p: Partial<HrExpenseCategory>) => setD((now) => ({ ...now, categories: now.categories.map((c, i) => (i === index ? { ...c, ...p } : c)) }));
  const rate = (index: number, p: Partial<{ currency: string; rate: string }>) => setD((now) => ({ ...now, fixedRates: now.fixedRates.map((r, i) => (i === index ? { ...r, ...p } : r)) }));
  const choosePayers = (payerIds: string[], added?: { id: string; name: string }) => {
    if (added) setNames((all) => ({ ...all, [added.id]: added.name }));
    setD((now) => ({ ...now, payerIds }));
  };
  const save = useMutation({
    mutationFn: (input: HrExpenseSettingsInput) => hrExpensesApi.saveSettings(input),
    onSuccess: (next) => {
      toast.success("Saved");
      qc.setQueryData(HR_EXPENSE_SETTINGS_KEY, next);
      runInBackground(qc.invalidateQueries({ queryKey: HR_EXPENSES_KEY }));
    },
    onError: (err: unknown) => {
      setProblem(serverMessage(err, "Could not save. Try again."));
      setConflict(errorCode(err) === "HR_EXPENSE_SETTINGS_CHANGED");
    }
  });
  const submit = () => {
    setProblem(null);
    setConflict(false);
    const parsed = hrExpenseSettingsInputSchema.safeParse(d);
    if (parsed.success) {
      setErrors({});
      return save.mutate(parsed.data);
    }
    const found = fieldErrors(parsed.error.issues);
    setErrors(found);
    setProblem(Object.values(found)[0] ?? "Check the fields.");
  };
  return (
    <div className="grid min-w-0 gap-4">
      <div className="min-w-0">
                <p className="text-sm text-muted-foreground">Going over a limit asks for a reason. It is never refused by itself.</p>
      </div>
      {readOnly && <HrReadOnlyNote>You can see these settings but not change them.</HrReadOnlyNote>}
      {!view.keysReady && <HrReadOnlyNote>HR encryption keys are not set up, so no receipt can be stored yet.</HrReadOnlyNote>}
      {!view.chainConfigured && <HrReadOnlyNote>No expense approval chain is saved yet: the manager approves first, then an HR approver.</HrReadOnlyNote>}
      <fieldset disabled={readOnly} className="grid min-w-0 gap-4">
        <section aria-label="Categories" {...revealProps(0, HR_CARD_CLASS)}>
          <h3 className="text-sm font-semibold">Categories and limits</h3>
          {d.categories.map((c, i) => (
            <div key={c.id} className="grid min-w-0 gap-3 rounded-lg border border-border p-3">
              <div className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <HrField label={`Category ${i + 1} name`} required error={errors[`categories.${i}.name`]}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={60} value={c.name} onChange={(e) => patch(i, { name: e.target.value })} />}</HrField>
                <HrField label="Unit" error={errors[`categories.${i}.unit`]} help="night, km">{(p) => <Input {...p} className="min-h-[44px]" maxLength={20} value={c.unit ?? ""} onChange={(e) => patch(i, { unit: e.target.value.trim() ? e.target.value : null })} />}</HrField>
                <HrField label="Limit">
                  {(p) => (
                    <select {...p} className={HR_SELECT_CLASS} value={c.limit?.per ?? ""} onChange={(e) => patch(i, { limit: e.target.value ? { per: e.target.value as HrExpenseLimitType, amount: c.limit?.amount ?? "" } : null })}>
                      <option value="">No limit</option>
                      {hrExpenseLimitTypes.map((t) => <option key={t} value={t}>{HR_EXPENSE_LIMIT_LABELS[t]}</option>)}
                    </select>
                  )}
                </HrField>
                {c.limit && <HrField label={`Limit in ${d.currency}`} required error={errors[`categories.${i}.limit.amount`]}>{(p) => <Input {...p} inputMode="decimal" className="min-h-[44px]" value={c.limit!.amount} onChange={(e) => patch(i, { limit: { per: c.limit!.per, amount: e.target.value } })} />}</HrField>}
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-4">
                <Toggle checked={c.health} onChange={(health) => patch(i, { health })}>Receipts can show health details</Toggle>
                <Button type="button" variant="ghost" className="min-h-[44px]" onClick={() => patch(i, { archived: !c.archived })}>{c.archived ? "Use again" : "Archive"}</Button>
                {!view.used.includes(c.id) && <Button type="button" variant="ghost" className="min-h-[44px]" disabled={d.categories.length === 1} onClick={() => setD({ ...d, categories: d.categories.filter((x) => x.id !== c.id) })}>Remove</Button>}
                {c.archived && <Badge variant="muted">Archived</Badge>}
              </div>
            </div>
          ))}
          {errors.categories && <p role="alert" className="text-sm text-destructive">{errors.categories}</p>}
          <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={d.categories.length >= 40} onClick={() => setD({ ...d, categories: [...d.categories, { id: newItemId(), name: "", limit: null, unit: null, health: false, archived: false }] })}>
            <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Add a category
          </Button>
        </section>
        <section aria-label="Rules" {...revealProps(1, HR_CARD_CLASS)}>
          <h3 className="text-sm font-semibold">Rules</h3>
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <HrField label="Currency" required error={errors.currency}>{(p) => <Input {...p} maxLength={3} className="min-h-[44px] uppercase" value={d.currency} onChange={(e) => setD({ ...d, currency: e.target.value.toUpperCase() })} />}</HrField>
            <HrField label="Receipt needed above" error={errors.receiptAbove} help="0 means every expense. Empty means never.">{(p) => <Input {...p} inputMode="decimal" className="min-h-[44px]" value={d.receiptAbove ?? ""} onChange={(e) => setD({ ...d, receiptAbove: e.target.value.trim() || null })} />}</HrField>
            <HrField label="Late after this many days" error={errors.windowDays} help="Empty means no window.">{(p) => <Input {...p} type="number" className="min-h-[44px]" value={d.windowDays ?? ""} onChange={(e) => setD({ ...d, windowDays: e.target.value === "" ? null : Number(e.target.value) })} />}</HrField>
            <HrField label="A late expense">
              {(p) => (
                <select {...p} className={HR_SELECT_CLASS} value={d.lateRule} onChange={(e) => setD({ ...d, lateRule: e.target.value as "WARN" | "REFUSE" })}>
                  <option value="WARN">Needs a reason</option>
                  <option value="REFUSE">Cannot be sent</option>
                </select>
              )}
            </HrField>
          </div>
        </section>
        <section aria-label="Company rates" {...revealProps(2, HR_CARD_CLASS)}>
          <h3 className="text-sm font-semibold">Company exchange rates</h3>
          {d.fixedRates.map((r, i) => (
            <div key={i} className="grid min-w-0 grid-cols-[6rem_minmax(0,1fr)_auto] items-end gap-2">
              <HrField label="Currency" error={errors[`fixedRates.${i}.currency`]}>{(p) => <Input {...p} maxLength={3} className="min-h-[44px] uppercase" value={r.currency} onChange={(e) => rate(i, { currency: e.target.value.toUpperCase() })} />}</HrField>
              <HrField label={`1 unit in ${d.currency}`} error={errors[`fixedRates.${i}.rate`]}>{(p) => <Input {...p} inputMode="decimal" className="min-h-[44px]" value={r.rate} onChange={(e) => rate(i, { rate: e.target.value })} />}</HrField>
              <Button type="button" variant="ghost" className="min-h-[44px] min-w-[44px] px-0" aria-label={`Remove rate ${i + 1}`} onClick={() => setD({ ...d, fixedRates: d.fixedRates.filter((_, at) => at !== i) })}>
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          ))}
          {errors.fixedRates && <p role="alert" className="text-sm text-destructive">{errors.fixedRates}</p>}
          <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={d.fixedRates.length >= 40} onClick={() => setD({ ...d, fixedRates: [...d.fixedRates, { currency: "", rate: "" }] })}>Add a rate</Button>
        </section>
        <section aria-label="Who pays" {...revealProps(3, HR_CARD_CLASS)}>
          <h3 className="text-sm font-semibold">Who pays approved claims</h3>
          <p className="text-xs text-muted-foreground">With nobody named, everyone who may configure HR can pay.</p>
          {reachLocked && !readOnly && <HrReadOnlyNote>Only a super admin can choose who pays claims.</HrReadOnlyNote>}
          <PeopleList label="Finance people" ids={d.payerIds} names={names} disabled={reachLocked} onChange={choosePayers} />
        </section>
      </fieldset>
      <SupportProblem message={problem} conflict={conflict} onReload={reload} />
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-3">
          <Button className="min-h-[44px]" disabled={!dirty || save.isPending} onClick={submit}>
            <Save className="mr-2 h-4 w-4" aria-hidden="true" />
            {save.isPending ? "Saving..." : "Save"}
          </Button>
          <span role="status" className="text-xs text-muted-foreground">{dirty ? "You have unsaved changes." : ""}</span>
        </div>
      )}
    </div>
  );
}
