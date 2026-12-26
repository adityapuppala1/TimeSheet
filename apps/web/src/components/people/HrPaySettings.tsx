/** HR settings, Pay records (hr:config or hr:pay): the parts of pay, the basic pay check and who may see pay. No amounts. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Lock, Plus, Save, Trash2 } from "lucide-react";
import { useState } from "react";
import { canChangeHrReachSettings, canConfigureHrms, canViewHrms, hrPayCurrencies, hrPaySettingsInputSchema, type HrPaySettingsInput, type HrPaySettingsView } from "@timesheet/shared";
import { newItemId } from "../../lib/hr-hiring";
import { fieldErrors } from "../../lib/hr-organisation";
import { errorCode } from "../../lib/hr-support";
import { serverMessage } from "../../lib/payroll";
import { runInBackground } from "../../lib/run-in-background";
import { useHrmsStatus } from "../../lib/use-hrms";
import { usePayModule } from "../../lib/use-hr-pay";
import { HR_PAY_ACCESS_KEY, HR_PAY_SETTINGS_KEY, hrPayApi } from "../../services/hr-pay-api";
import { useAuthStore } from "../../store/auth";
import { NoteBox } from "../exit-work/exit-ui";
import { SupportProblem } from "../support/support-ui";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { HrField, HrLoadError, HrReadOnlyNote, HR_CARD_CLASS, HR_SELECT_CLASS } from "./hr-org-ui";
import { PeopleList, Toggle } from "./HrSupportSettingsShared";
import { HrEmptyState, revealProps } from "./ui";

export function HrPaySettings({ readOnly }: Readonly<{ readOnly: boolean }>) {
  const user = useAuthStore((s) => s.user);
  const may = canConfigureHrms(user) || canViewHrms(user);
  const status = useHrmsStatus();
  const { entitled } = usePayModule();
  const q = useQuery({ queryKey: HR_PAY_SETTINGS_KEY, queryFn: hrPayApi.settings, enabled: may && entitled, refetchOnWindowFocus: false, retry: false });
  if (!may) return <HrReadOnlyNote>Pay settings need the HR configuration permission.</HrReadOnlyNote>;
  if (status && !entitled) return <HrEmptyState title="Pay records are not in your plan" description="Pay records are part of the Enterprise plan. Nothing is stored until it is switched on." icon={Lock} />;
  if (!status || q.isLoading) return <Skeleton className="h-64 w-full" />;
  if (!q.data) return <HrLoadError error={q.error} fallback="The pay settings could not be loaded." onRetry={() => q.refetch()} />;
  return <Editor key={`${q.data.version}:${q.data.minBasicPercent}`} view={q.data} readOnly={readOnly || !canConfigureHrms(user)} reload={() => q.refetch()} />;
}

const toInput = (v: HrPaySettingsView): HrPaySettingsInput => ({
  version: v.version,
  components: v.components,
  currency: v.currency,
  minBasicPercent: v.minBasicPercent,
  minBasicPercentSeen: v.minBasicPercent,
  staffIds: v.staffIds,
  managersSeePay: v.managersSeePay,
  employeesSeePay: v.employeesSeePay,
  includeInPayrollExport: v.includeInPayrollExport
});

const partName = (label: string, index: number) => label || `Part ${index + 1}`;
const currencyName = (code: string) => new Intl.DisplayNames(["en"], { type: "currency" }).of(code) ?? code;

function Editor({ view, readOnly, reload }: Readonly<{ view: HrPaySettingsView; readOnly: boolean; reload: () => Promise<unknown> }>) {
  const qc = useQueryClient();
  const self = useAuthStore((s) => s.user?.id);
  const reachLocked = useAuthStore((s) => !canChangeHrReachSettings(s.user)) || readOnly;
  const [saved] = useState(() => toInput(view));
  const [d, setD] = useState(saved);
  const [names, setNames] = useState<Record<string, string>>(() => Object.fromEntries(view.staff.map((p) => [p.id, p.name])));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [selfRefused, setSelfRefused] = useState(false);
  const dirty = JSON.stringify(d) !== JSON.stringify(saved);
  const patch = (index: number, p: Partial<HrPaySettingsInput["components"][number]>) => setD((now) => ({ ...now, components: now.components.map((c, i) => (i === index ? { ...c, ...p } : c)) }));
  const save = useMutation({
    mutationFn: (input: HrPaySettingsInput) => hrPayApi.saveSettings(input),
    onSuccess: (next) => {
      toast.success("Saved");
      qc.setQueryData(HR_PAY_SETTINGS_KEY, next);
      runInBackground(qc.invalidateQueries({ queryKey: HR_PAY_ACCESS_KEY }));
    },
    onError: (err: unknown) => {
      setProblem(serverMessage(err, "Could not save. Try again."));
      setConflict(errorCode(err) === "HR_PAY_SETTINGS_CHANGED");
      setSelfRefused(errorCode(err) === "HR_PAY_SELF");
    }
  });
  const submit = () => {
    setProblem(null);
    setConflict(false);
    setSelfRefused(false);
    const parsed = hrPaySettingsInputSchema.safeParse(d);
    if (parsed.success) {
      setErrors({});
      return save.mutate(parsed.data);
    }
    const found = fieldErrors(parsed.error.issues);
    setErrors(found);
    setProblem(Object.values(found)[0] ?? "Check the fields.");
  };
  const chooseStaff = (staffIds: string[], added?: { id: string; name: string }) => {
    if (added?.id === self) return setSelfRefused(true);
    setSelfRefused(false);
    if (added) setNames((all) => ({ ...all, [added.id]: added.name }));
    setD((now) => ({ ...now, staffIds }));
  };
  return (
    <div className="grid min-w-0 gap-4">
      <div className="min-w-0">
                <p className="text-sm text-muted-foreground">Parts of pay, the basic pay check and who may see pay.</p>
      </div>
      {readOnly && <HrReadOnlyNote>You can see these settings but not change them.</HrReadOnlyNote>}
      {!view.encryptionKeysConfigured && <NoteBox tone="warn"><span className="font-semibold">Pay cannot be saved yet.</span> The server has no encryption keys. Ask whoever runs it to add them.</NoteBox>}
      {view.approvers < 2 && <NoteBox tone="warn"><span className="font-semibold">Only one person can approve pay.</span> A change needs two people: the one who prepares it and another who approves.</NoteBox>}
      {selfRefused && <NoteBox tone="warn" role="alert"><span className="font-semibold">You cannot give yourself access to pay.</span> Another super admin can add you.</NoteBox>}
      <fieldset disabled={readOnly} className="grid min-w-0 gap-4">
        <section aria-label="Parts of pay" {...revealProps(0, HR_CARD_CLASS)}>
          <h3 className="text-sm font-semibold">Parts of pay</h3>
          <ul className="grid min-w-0 gap-2">
            {d.components.map((c, i) => (
              <li key={c.id} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-end gap-2 sm:grid-cols-[minmax(0,1fr)_10rem_auto]">
                <HrField label={`Part ${i + 1} name`} error={errors[`components.${i}.label`]}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={60} value={c.label} onChange={(e) => patch(i, { label: e.target.value })} />}</HrField>
                <label className="order-last flex min-h-[44px] items-center gap-2 text-sm sm:order-none">
                  <input type="checkbox" className="h-4 w-4 accent-primary" checked={c.basic} aria-label={`${partName(c.label, i)} counts as basic`} onChange={(e) => patch(i, { basic: e.target.checked })} />
                  Counts as basic
                </label>
                <Button type="button" variant="ghost" className="min-h-[44px] min-w-[44px] px-0" aria-label={`Remove ${partName(c.label, i)}`} disabled={d.components.length === 1} onClick={() => setD({ ...d, components: d.components.filter((x) => x.id !== c.id) })}>
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
          {errors.components && <p role="alert" className="text-sm text-destructive">{errors.components}</p>}
          <p className="text-xs text-muted-foreground">Removing a part keeps it on old records.</p>
          <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={d.components.length >= 20} onClick={() => setD({ ...d, components: [...d.components, { id: newItemId(), label: "", basic: false }] })}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add part
          </Button>
        </section>
        <section aria-label="Rules" {...revealProps(1, HR_CARD_CLASS)}>
          <h3 className="text-sm font-semibold">Rules</h3>
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <HrField label="Currency" error={errors.currency}>
              {(p) => (
                <select {...p} className={HR_SELECT_CLASS} value={d.currency} onChange={(e) => setD({ ...d, currency: e.target.value as HrPaySettingsInput["currency"] })}>
                  {hrPayCurrencies.map((c) => <option key={c} value={c}>{currencyName(c)}</option>)}
                </select>
              )}
            </HrField>
            <HrField label="Least share of basic pay, %" error={errors.minBasicPercent} help="The same value as on the offer settings page. 0 means no check.">
              {(p) => <Input {...p} type="number" min={0} max={100} className="min-h-[44px]" value={Number.isNaN(d.minBasicPercent) ? "" : d.minBasicPercent} onChange={(e) => setD({ ...d, minBasicPercent: e.target.value === "" ? Number.NaN : Number(e.target.value) })} />}
            </HrField>
          </div>
        </section>
        <section aria-label="Who can see pay" {...revealProps(2, HR_CARD_CLASS)}>
          <h3 className="text-sm font-semibold">Who can see pay</h3>
          <NoteBox>HR Admin and Super Admin can always see pay. Add HR staff here by name.</NoteBox>
          {reachLocked && !readOnly && <HrReadOnlyNote>Only a super admin can change who may see pay.</HrReadOnlyNote>}
          <p className="text-sm font-semibold">Also these people</p>
          <PeopleList label="People who may see pay" ids={d.staffIds} names={names} disabled={reachLocked} onChange={chooseStaff} />
          {!reachLocked && <p className="text-xs text-muted-foreground">You cannot add yourself.</p>}
          <Toggle checked={d.employeesSeePay} disabled={reachLocked} onChange={(employeesSeePay) => setD({ ...d, employeesSeePay })}>
            People see their own pay
            <span className="block text-xs font-normal text-muted-foreground">From the first day of each record, without notes or names.</span>
          </Toggle>
          <Toggle checked={d.managersSeePay} disabled={reachLocked} onChange={(managersSeePay) => setD({ ...d, managersSeePay })}>
            Managers see their team's pay
            <span className="block text-xs font-normal text-muted-foreground">Off at first. Needed before managers can propose raises.</span>
          </Toggle>
          <Toggle checked={d.includeInPayrollExport} disabled={reachLocked} onChange={(includeInPayrollExport) => setD({ ...d, includeInPayrollExport })}>
            Include pay in the payroll export
            <span className="block text-xs font-normal text-muted-foreground">Only for people who may see pay. Each export is recorded.</span>
          </Toggle>
        </section>
      </fieldset>
      <SupportProblem message={problem} conflict={conflict} onReload={reload} />
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-3">
          <Button className="min-h-[44px]" disabled={!dirty || save.isPending} onClick={submit}>
            <Save className="h-4 w-4" aria-hidden="true" />
            {save.isPending ? "Saving..." : "Save"}
          </Button>
          <span role="status" className="text-xs text-muted-foreground">{dirty ? "You have unsaved changes." : ""}</span>
        </div>
      )}
    </div>
  );
}
