/** HR settings, Assets (hr:config): types and number prefixes, what each designation gets, and who else may keep the register. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Save, Trash2 } from "lucide-react";
import { useState } from "react";
import {
  canConfigureHrms,
  formatHrAssetCode,
  HR_ASSET_KEEPERS_MAX,
  hrAssetSettingsInputSchema,
  hrAssetTypeSchema,
  hrPayCurrencies,
  type HrAssetSettingsInput,
  type HrAssetSettingsView,
  type HrAssetTypeView,
  type HrPayCurrency
} from "@timesheet/shared";
import { fieldErrors } from "../../lib/hr-organisation";
import { runInBackground } from "../../lib/run-in-background";
import { useHrmsStatus } from "../../lib/use-hrms";
import { HR_ASSET_SETTINGS_KEY, HR_ASSETS_KEY, hrAssetsApi } from "../../services/hr-assets-api";
import { HR_STATUS_KEY } from "../../services/hr-api";
import { useAuthStore } from "../../store/auth";
import { HrProblem } from "../hiring/HrConflict";
import { AddMenu } from "../joining/AddMenu";
import { useHrWrite } from "../joining/use-hr-write";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { HrField, HrLoadError, HrReadOnlyNote, HR_CARD_CLASS, HR_SELECT_CLASS } from "./hr-org-ui";
import { PersonPicker } from "./PersonPicker";
import { HrToggleRow } from "./HrSupportSettingsShared";

export function HrAssetSettings({ readOnly }: Readonly<{ readOnly: boolean }>) {
  const user = useAuthStore((s) => s.user);
  const status = useHrmsStatus();
  const settings = useQuery({ queryKey: HR_ASSET_SETTINGS_KEY, queryFn: hrAssetsApi.settings, enabled: canConfigureHrms(user), refetchOnWindowFocus: false, retry: false });
  if (!canConfigureHrms(user)) return <HrReadOnlyNote>Asset settings need the HR configuration permission.</HrReadOnlyNote>;
  if (settings.isLoading) return <Skeleton className="h-64 w-full" />;
  if (settings.isError || !settings.data) return <HrLoadError error={settings.error} fallback="The asset settings could not be loaded." onRetry={() => settings.refetch()} />;
  const off = status !== undefined && !status.enabled.assets;
  const locked = readOnly || off;
  return (
    <div className="grid min-w-0 gap-4">
      {off && <HrReadOnlyNote>Assets is off, so these settings cannot be changed. Switch it on in Modules first.</HrReadOnlyNote>}
      <Types view={settings.data} locked={locked} />
      <Rules key={settings.data.version} view={settings.data} locked={locked} reload={() => settings.refetch()} />
    </div>
  );
}

function Types({ view, locked }: Readonly<{ view: HrAssetSettingsView; locked: boolean }>) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState<HrAssetTypeView | "new" | null>(null);
  const write = useHrWrite<HrAssetSettingsView>("Could not save the type. Try again.");
  const apply = (next: HrAssetSettingsView) => {
    qc.setQueryData(HR_ASSET_SETTINGS_KEY, next);
    runInBackground(qc.invalidateQueries({ queryKey: HR_ASSETS_KEY }));
    setEditing(null);
  };
  return (
    <section aria-label="Types" className={HR_CARD_CLASS}>
      <h3 className="text-sm font-semibold">Types</h3>
      <p className="text-xs text-muted-foreground">Each type has a number prefix. Numbers run per prefix, for example {formatHrAssetCode("AST", 171)}.</p>
      <ul className="grid min-w-0 gap-2">
        {view.types.map((t) => (
          <li key={t.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-2 text-sm">
            <div className="min-w-0">
              <p className="break-words font-semibold">{t.name}</p>
              <p className="text-xs text-muted-foreground">{`${t.prefix} · ${t.assets} assets, ${t.inStock} in stock${t.needsSerial ? " · needs a serial number" : ""}`}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {t.archived && <Badge variant="muted">Archived</Badge>}
              <Button variant="outline" className="min-h-[44px]" disabled={locked} aria-label={`Edit ${t.name}`} onClick={() => setEditing(t)}>Edit</Button>
              <Button variant="ghost" className="min-h-[44px]" disabled={locked || write.pending} aria-label={`${t.archived ? "Restore" : "Archive"} ${t.name}`} onClick={() => write.run(() => hrAssetsApi.archiveType(t.id, !t.archived), apply)}>{t.archived ? "Restore" : "Archive"}</Button>
            </div>
          </li>
        ))}
      </ul>
      {editing === null ? (
        <Button variant="outline" className="min-h-[44px] justify-self-start" disabled={locked} onClick={() => setEditing("new")}>
          <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Add a type
        </Button>
      ) : (
        <TypeForm key={editing === "new" ? "new" : editing.id} type={editing === "new" ? null : editing} pending={write.pending} onCancel={() => setEditing(null)} onSave={(input) => write.run(() => (editing === "new" ? hrAssetsApi.addType(input) : hrAssetsApi.updateType(editing.id, input)), apply)} />
      )}
      <HrProblem text={write.problem} />
    </section>
  );
}

function TypeForm({ type, pending, onSave, onCancel }: Readonly<{ type: HrAssetTypeView | null; pending: boolean; onSave: (input: { name: string; prefix: string; needsSerial: boolean }) => void; onCancel: () => void }>) {
  const [form, setForm] = useState({ name: type?.name ?? "", prefix: type?.prefix ?? "AST", needsSerial: type?.needsSerial ?? false });
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <form
      noValidate
      aria-label={type ? `Edit ${type.name}` : "New type"}
      className="grid min-w-0 gap-2 rounded-lg border border-border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        const parsed = hrAssetTypeSchema.safeParse(form);
        setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
        if (parsed.success) onSave(parsed.data);
      }}
    >
      <HrField label="Name" required error={errors.name}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={60} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}</HrField>
      <HrField label="Number prefix" required error={errors.prefix}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={8} value={form.prefix} onChange={(e) => setForm({ ...form, prefix: e.target.value })} />}</HrField>
      <div className="flex min-h-[44px] items-center gap-3">
        <Checkbox id="needs-serial" checked={form.needsSerial} onCheckedChange={(v) => setForm({ ...form, needsSerial: v === true })} />
        <Label htmlFor="needs-serial">A new asset needs a serial number</Label>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="min-h-[44px]" disabled={pending}>Save type</Button>
        <Button type="button" variant="ghost" className="min-h-[44px]" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

const inputOf = (view: HrAssetSettingsView): HrAssetSettingsInput => ({ version: view.version, keepersEnabled: view.keepersEnabled, keeperIds: view.keeperIds, confirmText: view.confirmText, warrantyDays: view.warrantyDays, currency: view.currency, packs: view.packs });

function Rules({ view, locked, reload }: Readonly<{ view: HrAssetSettingsView; locked: boolean; reload: () => Promise<unknown> }>) {
  const qc = useQueryClient();
  const [saved] = useState(() => inputOf(view));
  const [d, setD] = useState(saved);
  const [people, setPeople] = useState<Record<string, string>>(() => Object.fromEntries(view.keepers.map((k) => [k.id, k.name])));
  const write = useHrWrite<HrAssetSettingsView>("Could not save. Try again.");
  const set = (patch: Partial<HrAssetSettingsInput>) => setD((now) => ({ ...now, ...patch }));
  const dirty = JSON.stringify(d) !== JSON.stringify(saved);
  const keepersOn = d.keepersEnabled === true;
  const types = view.types.filter((t) => !t.archived);
  const submit = () => {
    const parsed = hrAssetSettingsInputSchema.safeParse(d);
    if (!parsed.success) return write.setProblem(parsed.error.issues[0].message);
    write.run(() => hrAssetsApi.saveSettings(parsed.data), (next) => {
      toast.success("Saved");
      qc.setQueryData(HR_ASSET_SETTINGS_KEY, next);
      // Who is a keeper decides the menu, so it is asked again.
      runInBackground(qc.invalidateQueries({ queryKey: HR_STATUS_KEY }));
    });
  };
  const tickPack = (at: number, typeId: string, on: boolean) => {
    const pick = (ids: string[]) => (on ? [...ids, typeId] : ids.filter((x) => x !== typeId));
    set({ packs: d.packs.map((p, i) => (i === at ? { ...p, typeIds: pick(p.typeIds) } : p)) });
  };
  const usedDesignations = new Set(d.packs.map((p) => p.designationId));
  const nameOf = (id: string | null) => (id === null ? "Everybody else" : (view.designations.find((x) => x.id === id)?.name ?? "A designation"));
  const addable = [...(usedDesignations.has(null) ? [] : [{ id: "rest", name: "Everybody else" }]), ...view.designations.filter((x) => !usedDesignations.has(x.id))];
  return (
    <>
      <section aria-label="Packs" className={HR_CARD_CLASS}>
        <h3 className="text-sm font-semibold">What a person gets</h3>
        <p className="text-xs text-muted-foreground">A suggestion shown on the joiner, the person and the issue form.</p>
        {d.packs.map((pack, at) => (
          <fieldset key={pack.designationId ?? "rest"} className="grid min-w-0 gap-1 rounded-lg border border-border p-3">
            <legend className="px-1 text-sm font-semibold">{nameOf(pack.designationId)}</legend>
            <div className="flex min-w-0 flex-wrap gap-x-4">
              {types.map((t) => {
                const boxId = `pack-${at}-${t.id}`;
                return (
                  <div key={t.id} className="flex min-h-[44px] items-center gap-2">
                    <Checkbox id={boxId} disabled={locked} checked={pack.typeIds.includes(t.id)} onCheckedChange={(v) => tickPack(at, t.id, v === true)} />
                    <Label htmlFor={boxId}>{t.name}</Label>
                  </div>
                );
              })}
            </div>
            <Button type="button" variant="ghost" className="min-h-[44px] justify-self-start" disabled={locked} aria-label={`Remove the pack for ${nameOf(pack.designationId)}`} onClick={() => set({ packs: d.packs.filter((_, i) => i !== at) })}>
              <Trash2 className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Remove
            </Button>
          </fieldset>
        ))}
        {addable.length > 0 && <AddMenu label="Add a pack" items={addable} disabled={locked} onChoose={(id) => set({ packs: [...d.packs, { designationId: id === "rest" ? null : id, typeIds: [] }] })} />}
      </section>
      <section aria-label="Rules" className={HR_CARD_CLASS}>
        <h3 className="text-sm font-semibold">Rules</h3>
        <HrField label="What the employee confirms">{(p) => <Textarea {...p} rows={3} maxLength={500} disabled={locked} value={d.confirmText} onChange={(e) => set({ confirmText: e.target.value })} />}</HrField>
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          <HrField label="Warn this many days before a warranty ends">{(p) => <Input {...p} type="number" min={7} max={365} className="min-h-[44px]" disabled={locked} value={d.warrantyDays} onChange={(e) => set({ warrantyDays: Number(e.target.value) })} />}</HrField>
          <HrField label="Currency for cost">
            {(p) => (
              <select {...p} className={HR_SELECT_CLASS} disabled={locked} value={d.currency} onChange={(e) => set({ currency: e.target.value as HrPayCurrency })}>
                {hrPayCurrencies.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            )}
          </HrField>
        </div>
      </section>
      <section aria-label="Keepers" className={HR_CARD_CLASS}>
        <h3 className="text-sm font-semibold">Keepers</h3>
        <HrToggleRow id="keepers-on" label="Let people without an HR role run the register" hint="For example IT. They see no purchase cost and cannot change these settings. Off: HR only." checked={keepersOn} disabled={locked} onChange={(v) => set({ keepersEnabled: v })} />
        {keepersOn && (
          <>
            <ul className="grid min-w-0 gap-1">
              {d.keeperIds.map((id) => (
                <li key={id} className="flex min-w-0 items-center justify-between gap-2 text-sm">
                  <span className="min-w-0 break-words">{people[id] ?? "A person"}</span>
                  <Button type="button" variant="ghost" className="min-h-[44px]" disabled={locked} aria-label={`Remove ${people[id] ?? "this person"}`} onClick={() => set({ keeperIds: d.keeperIds.filter((x) => x !== id) })}>Remove</Button>
                </li>
              ))}
            </ul>
            {!locked && d.keeperIds.length < HR_ASSET_KEEPERS_MAX && (
              <PersonPicker
                label="Add a keeper"
                value={null}
                onChange={(p) => {
                  if (!p || d.keeperIds.includes(p.id)) return;
                  setPeople({ ...people, [p.id]: p.name });
                  set({ keeperIds: [...d.keeperIds, p.id] });
                }}
              />
            )}
          </>
        )}
      </section>
      <HrProblem text={write.problem} onReload={write.conflict ? () => { write.clear(); runInBackground(reload()); } : undefined} />
      <Button className="min-h-[44px] justify-self-start" disabled={locked || !dirty || write.pending} onClick={submit}>
        <Save className="mr-2 h-4 w-4" aria-hidden="true" />
        {write.pending ? "Saving..." : "Save"}
      </Button>
    </>
  );
}
