/** HR settings, Helpdesk (hr:config; hr:view may read): categories, who works on them, target times and closing. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Save } from "lucide-react";
import { useState } from "react";
import { canChangeHrReachSettings, canConfigureHrms, canViewHrms, hrHelpdeskSettingsInputSchema, type HrCaseCategory, type HrHelpdeskSettingsInput, type HrHelpdeskSettingsView } from "@timesheet/shared";
import { newItemId } from "../../lib/hr-hiring";
import { fieldErrors } from "../../lib/hr-organisation";
import { errorCode } from "../../lib/hr-support";
import { serverMessage } from "../../lib/payroll";
import { runInBackground } from "../../lib/run-in-background";
import { HR_HELP_KEY, HR_HELP_SETTINGS_KEY, hrHelpApi } from "../../services/hr-help-api";
import { useAuthStore } from "../../store/auth";
import { SupportProblem } from "../support/support-ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { HrField, HrLoadError, HrReadOnlyNote, HR_CARD_CLASS } from "./hr-org-ui";
import { PeopleList, Toggle } from "./HrSupportSettingsShared";
import { PersonPicker } from "./PersonPicker";
import { revealProps } from "./ui";

export function HrHelpdeskSettings({ readOnly }: Readonly<{ readOnly: boolean }>) {
  const user = useAuthStore((s) => s.user);
  const may = canConfigureHrms(user) || canViewHrms(user);
  const settings = useQuery({ queryKey: HR_HELP_SETTINGS_KEY, queryFn: hrHelpApi.settings, enabled: may, refetchOnWindowFocus: false, retry: false });
  if (!may) return <HrReadOnlyNote>Helpdesk settings need the HR configuration permission.</HrReadOnlyNote>;
  if (settings.isLoading) return <Skeleton className="h-64 w-full" />;
  if (settings.isError || !settings.data) return <HrLoadError error={settings.error} fallback="The helpdesk settings could not be loaded." onRetry={() => settings.refetch()} />;
  return <Editor key={settings.data.version} view={settings.data} readOnly={readOnly || !settings.data.canEdit} reload={() => settings.refetch()} />;
}

const toInput = (v: HrHelpdeskSettingsView): HrHelpdeskSettingsInput => ({ version: v.version, categories: v.categories, waitingDays: v.waitingDays, closeAfterDays: v.closeAfterDays, reopenDays: v.reopenDays });
const days = (text: string) => (text === "" ? Number.NaN : Number(text));
const shown = (n: number) => (Number.isNaN(n) ? "" : n);

function Editor({ view, readOnly, reload }: Readonly<{ view: HrHelpdeskSettingsView; readOnly: boolean; reload: () => Promise<unknown> }>) {
  const qc = useQueryClient();
  const [saved] = useState(() => toInput(view));
  const [d, setD] = useState(saved);
  const [names, setNames] = useState<Record<string, string>>(() => Object.fromEntries(view.people.map((p) => [p.id, p.name])));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const aiLocked = useAuthStore((s) => !canChangeHrReachSettings(s.user)) || readOnly;
  const [problem, setProblem] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const dirty = JSON.stringify(d) !== JSON.stringify(saved);
  const patch = (index: number, p: Partial<HrCaseCategory>) => setD((now) => ({ ...now, categories: now.categories.map((c, i) => (i === index ? { ...c, ...p } : c)) }));
  const remember = (p: { id: string; name: string }) => setNames((all) => ({ ...all, [p.id]: p.name }));
  const choose = (index: number, key: "ownerId" | "escalateToId", person: { id: string; name: string } | null) => {
    if (person) remember(person);
    patch(index, { [key]: person?.id ?? null });
  };
  const chooseHandlers = (index: number, handlerIds: string[], added?: { id: string; name: string }) => {
    if (added) remember(added);
    patch(index, { handlerIds });
  };
  const save = useMutation({
    mutationFn: (input: HrHelpdeskSettingsInput) => hrHelpApi.saveSettings(input),
    onSuccess: (next) => {
      toast.success("Saved");
      qc.setQueryData(HR_HELP_SETTINGS_KEY, next);
      runInBackground(qc.invalidateQueries({ queryKey: HR_HELP_KEY }));
    },
    onError: (err: unknown) => {
      setProblem(serverMessage(err, "Could not save. Try again."));
      setConflict(errorCode(err) === "HR_HELP_SETTINGS_CHANGED");
    }
  });
  const submit = () => {
    setProblem(null);
    setConflict(false);
    const parsed = hrHelpdeskSettingsInputSchema.safeParse(d);
    if (parsed.success) {
      setErrors({});
      return save.mutate(parsed.data);
    }
    const found = fieldErrors(parsed.error.issues);
    setErrors(found);
    setProblem(Object.values(found)[0] ?? "Check the fields.");
  };
  const picked = (id: string | null) => (id ? { id, name: names[id] ?? "Unknown person" } : null);
  return (
    <div className="grid min-w-0 gap-4">
      <div className="min-w-0">
                <p className="text-sm text-muted-foreground">With no owner and no handlers, everyone who manages HR sees the queue.</p>
      </div>
      {readOnly && <HrReadOnlyNote>You can see these settings but not change them.</HrReadOnlyNote>}
      {!view.keysReady && <HrReadOnlyNote>HR encryption keys are not set up, so no request can be stored yet.</HrReadOnlyNote>}
      <fieldset disabled={readOnly} className="grid min-w-0 gap-4">
        <section aria-label="Categories" {...revealProps(0, HR_CARD_CLASS)}>
          <h3 className="text-sm font-semibold">Categories</h3>
          {aiLocked && !readOnly && <HrReadOnlyNote>Only a super admin can let AI read a category's requests.</HrReadOnlyNote>}
          {d.categories.map((c, i) => (
            <div key={c.id} className="grid min-w-0 gap-3 rounded-lg border border-border p-3">
              <div className="grid min-w-0 gap-3 sm:grid-cols-[minmax(0,1fr)_10rem]">
                <HrField label={`Category ${i + 1} name`} required error={errors[`categories.${i}.name`]}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={60} value={c.name} onChange={(e) => patch(i, { name: e.target.value })} />}</HrField>
                <HrField label="Target in working days" required error={errors[`categories.${i}.targetDays`]}>{(p) => <Input {...p} type="number" min={1} max={60} className="min-h-[44px]" value={shown(c.targetDays)} onChange={(e) => patch(i, { targetDays: days(e.target.value) })} />}</HrField>
              </div>
              <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2">
                <PersonPicker label="Owner (gets every new request)" value={picked(c.ownerId)} onChange={(p) => choose(i, "ownerId", p)} />
                <PersonPicker label="Tell when the target passes" value={picked(c.escalateToId)} onChange={(p) => choose(i, "escalateToId", p)} />
              </div>
              <PeopleList label="Others who may work on it" ids={c.handlerIds} names={names} disabled={readOnly} onChange={(handlerIds, added) => chooseHandlers(i, handlerIds, added)} />
              <div className="flex min-w-0 flex-wrap items-center gap-4">
                <Toggle checked={c.aiAllowed} disabled={aiLocked} onChange={(aiAllowed) => patch(i, { aiAllowed })}>AI may read these requests</Toggle>
                <Button type="button" variant="ghost" className="min-h-[44px]" onClick={() => patch(i, { archived: !c.archived })}>{c.archived ? "Use again" : "Archive"}</Button>
                {!view.used.includes(c.id) && <Button type="button" variant="ghost" className="min-h-[44px]" disabled={d.categories.length === 1} onClick={() => setD({ ...d, categories: d.categories.filter((x) => x.id !== c.id) })}>Remove</Button>}
                {c.archived && <Badge variant="muted">Archived</Badge>}
              </div>
              <p className="text-xs text-muted-foreground">Keep AI off for anything about pay, bank, health or ID.</p>
            </div>
          ))}
          {errors.categories && <p role="alert" className="text-sm text-destructive">{errors.categories}</p>}
          <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={d.categories.length >= 30} onClick={() => setD({ ...d, categories: [...d.categories, { id: newItemId(), name: "", ownerId: null, handlerIds: [], targetDays: 3, escalateToId: null, aiAllowed: false, archived: false }] })}>
            <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Add a category
          </Button>
        </section>
        <section aria-label="Waiting and closing" {...revealProps(1, HR_CARD_CLASS)}>
          <h3 className="text-sm font-semibold">Waiting and closing</h3>
          <div className="grid min-w-0 gap-3 sm:grid-cols-3">
            <HrField label="Days to wait for the employee" error={errors.waitingDays}>{(p) => <Input {...p} type="number" className="min-h-[44px]" value={shown(d.waitingDays)} onChange={(e) => setD({ ...d, waitingDays: days(e.target.value) })} />}</HrField>
            <HrField label="Close this many days after resolving" error={errors.closeAfterDays}>{(p) => <Input {...p} type="number" className="min-h-[44px]" value={shown(d.closeAfterDays)} onChange={(e) => setD({ ...d, closeAfterDays: days(e.target.value) })} />}</HrField>
            <HrField label="Days to reopen after closing" error={errors.reopenDays}>{(p) => <Input {...p} type="number" className="min-h-[44px]" value={shown(d.reopenDays)} onChange={(e) => setD({ ...d, reopenDays: days(e.target.value) })} />}</HrField>
          </div>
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
