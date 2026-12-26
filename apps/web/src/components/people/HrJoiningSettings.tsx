/** HR settings, Onboarding and letters (hr:config): the joiner portal, what is asked, first week, goals, offices, guides and letter templates. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Save, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import {
  canConfigureHrms,
  HR_FIRST_WEEK_MAX,
  HR_JOINER_FIELD_LABELS,
  HR_JOINER_FIELD_NEED_LABELS,
  HR_JOINING_GOALS_MAX,
  HR_JOINING_GUIDES_MAX,
  HR_STAFF_LETTER_KIND_LABELS,
  hrGoalDays,
  hrJoinerFieldNeeds,
  hrJoinerFields,
  hrJoiningSettingsInputSchema,
  hrStaffLetterKinds,
  type EmploymentTypeKey,
  type HrJoinerFieldNeed,
  type HrJoiningSettingsInput,
  type HrJoiningSettingsView,
  type HrStaffLetterKind
} from "@timesheet/shared";
import { EMPLOYMENT_TYPE_OPTIONS } from "../../lib/employment-type";
import { fieldErrors } from "../../lib/hr-organisation";
import { newItemId } from "../../lib/hr-hiring";
import { runInBackground } from "../../lib/run-in-background";
import { useHrmsStatus } from "../../lib/use-hrms";
import { HR_JOINING_SETTINGS_KEY, hrJoiningApi } from "../../services/hr-joining-api";
import { useAuthStore } from "../../store/auth";
import { HrProblem } from "../hiring/HrConflict";
import { AddMenu } from "../joining/AddMenu";
import { useHrWrite } from "../joining/use-hr-write";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { HrField, HrLoadError, HrReadOnlyNote, HR_CARD_CLASS, HR_SELECT_CLASS } from "./hr-org-ui";
import { HrToggleRow } from "./HrSupportSettingsShared";

type Draft = HrJoiningSettingsInput;
type SetDraft = (patch: Partial<Draft>) => void;

export function joiningInput(view: HrJoiningSettingsView): Draft {
  const extra = new Set(["documentTypes", "sites", "problems", "photoCheck", "aiAnswers"]);
  return Object.fromEntries(Object.entries(view).filter(([key]) => !extra.has(key))) as unknown as Draft;
}

const PHOTO_CHECK: Record<HrJoiningSettingsView["photoCheck"], string> = {
  ON: "The AI photo check is on for certificates.",
  NO_IMAGE_MODEL: "The AI photo check is off: the model in use could not read a test image.",
  OFF: "The AI photo check is off. Switch it on in Workspace settings, AI, Capabilities & autonomy."
};

export function HrJoiningSettings({ readOnly }: Readonly<{ readOnly: boolean }>) {
  const user = useAuthStore((s) => s.user);
  const settings = useQuery({ queryKey: HR_JOINING_SETTINGS_KEY, queryFn: hrJoiningApi.settings, enabled: canConfigureHrms(user), refetchOnWindowFocus: false, retry: false });
  if (!canConfigureHrms(user)) return <HrReadOnlyNote>Onboarding settings need the HR configuration permission.</HrReadOnlyNote>;
  if (settings.isLoading) return <Skeleton className="h-64 w-full" />;
  if (settings.isError || !settings.data) return <HrLoadError error={settings.error} fallback="The onboarding settings could not be loaded." onRetry={() => settings.refetch()} />;
  return <Editor key={settings.data.version} view={settings.data} readOnly={readOnly} reload={() => settings.refetch()} />;
}

function Card({ title, help, children }: Readonly<{ title: string; help?: string; children: ReactNode }>) {
  return (
    <section aria-label={title} className={HR_CARD_CLASS}>
      <h3 className="text-sm font-semibold">{title}</h3>
      {help && <p className="text-xs text-muted-foreground">{help}</p>}
      {children}
    </section>
  );
}

function Remove({ label, onClick, disabled }: Readonly<{ label: string; onClick: () => void; disabled: boolean }>) {
  return (
    <Button type="button" variant="ghost" size="icon" className="h-11 w-11 shrink-0" aria-label={label} disabled={disabled} onClick={onClick}>
      <Trash2 className="h-4 w-4" aria-hidden="true" />
    </Button>
  );
}

function Add({ label, onClick, disabled }: Readonly<{ label: string; onClick: () => void; disabled: boolean }>) {
  return (
    <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={disabled} onClick={onClick}>
      <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
      {label}
    </Button>
  );
}

interface SectionProps {
  d: Draft;
  set: SetDraft;
  locked: boolean;
  view: HrJoiningSettingsView;
}

function PortalCard({ d, set, locked }: Readonly<SectionProps>) {
  return (
    <Card title="Joiner portal" help="A private link for people who accepted an offer. No login and no paid seat.">
      <HrToggleRow id="portal-on" label="Joiner portal" hint="Off: every link stops working. Nothing is deleted." checked={d.portalEnabled} disabled={locked} onChange={(v) => set({ portalEnabled: v })} />
      <HrToggleRow id="send-after" label="Send the link when an offer is accepted" hint="Off: HR sends it." checked={d.sendAfterOffer} disabled={locked} onChange={(v) => set({ sendAfterOffer: v })} />
      <HrToggleRow id="ask-policies" label="Ask joiners to read the policies" hint="The policies and the privacy notice that will apply to them." checked={d.askPolicies} disabled={locked} onChange={(v) => set({ askPolicies: v })} />
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <HrField label="Days a link works">{(p) => <Input {...p} type="number" min={1} max={90} className="min-h-[44px]" disabled={locked} value={d.linkDays} onChange={(e) => set({ linkDays: Number(e.target.value) })} />}</HrField>
        <HrField label="Remind this many days before joining" help="0 means never.">{(p) => <Input {...p} type="number" min={0} max={30} className="min-h-[44px]" disabled={locked} value={d.remindDaysBefore} onChange={(e) => set({ remindDaysBefore: Number(e.target.value) })} />}</HrField>
      </div>
    </Card>
  );
}

function RulesCard({ d, set, locked, view }: Readonly<SectionProps>) {
  const [type, setType] = useState<EmploymentTypeKey>("FULL_TIME");
  const rules = d.rules[type] ?? { fields: {}, documents: [] };
  const save = (patch: Partial<typeof rules>) => set({ rules: { ...d.rules, [type]: { ...rules, ...patch } } });
  return (
    <Card title="What is asked" help="By employment type. Somebody with none set is asked as full time.">
      <HrField label="Employment type">
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={type} onChange={(e) => setType(e.target.value as EmploymentTypeKey)}>
            {EMPLOYMENT_TYPE_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        )}
      </HrField>
      <ul className="grid min-w-0 grid-cols-1 gap-2 md:grid-cols-2">
        {hrJoinerFields.map((field) => (
          <li key={field} className="flex min-w-0 items-center justify-between gap-2">
            <span className="min-w-0 break-words text-sm">{HR_JOINER_FIELD_LABELS[field]}</span>
            <select aria-label={`${HR_JOINER_FIELD_LABELS[field]} for this type`} className={`${HR_SELECT_CLASS} !w-32 shrink-0`} disabled={locked} value={rules.fields[field] ?? "OPTIONAL"} onChange={(e) => save({ fields: { ...rules.fields, [field]: e.target.value as HrJoinerFieldNeed } })}>
              {hrJoinerFieldNeeds.map((n) => <option key={n} value={n}>{HR_JOINER_FIELD_NEED_LABELS[n]}</option>)}
            </select>
          </li>
        ))}
      </ul>
      <h3 className="text-sm font-semibold">Documents</h3>
      <ul className="grid min-w-0 gap-2">
        {view.documentTypes.map((doc) => {
          const chosen = rules.documents.find((x) => x.typeId === doc.id);
          const ticked = chosen !== undefined;
          const boxId = `doc-${type}-${doc.id}`;
          return (
            <li key={doc.id} className="flex min-h-[44px] min-w-0 flex-wrap items-center gap-3">
              <Checkbox id={boxId} disabled={locked || (!ticked && rules.documents.length >= 15)} checked={ticked} onCheckedChange={(v) => save({ documents: v === true ? [...rules.documents, { typeId: doc.id, required: true }] : rules.documents.filter((x) => x.typeId !== doc.id) })} />
              <Label htmlFor={boxId} className="min-w-0 flex-1 break-words">{doc.maskedCopyOnly ? `${doc.name} (masked copy)` : doc.name}</Label>
              {chosen && (
                <select aria-label={`${doc.name} is`} className={`${HR_SELECT_CLASS} !w-32`} disabled={locked} value={chosen.required ? "yes" : "no"} onChange={(e) => save({ documents: rules.documents.map((x) => (x.typeId === doc.id ? { ...x, required: e.target.value === "yes" } : x)) })}>
                  <option value="yes">Required</option>
                  <option value="no">Optional</option>
                </select>
              )}
            </li>
          );
        })}
      </ul>
      {view.documentTypes.length === 0 && <p className="text-sm text-muted-foreground">No document types can be asked for.</p>}
    </Card>
  );
}

function PlanDefaults({ d, set, locked }: Readonly<SectionProps>) {
  const week = (at: number, patch: Partial<Draft["firstWeek"][number]>) => set({ firstWeek: d.firstWeek.map((w, i) => (i === at ? { ...w, ...patch } : w)) });
  const goal = (at: number, patch: Partial<Draft["goals"][number]>) => set({ goals: d.goals.map((g, i) => (i === at ? { ...g, ...patch } : g)) });
  return (
    <Card title="First week and goals" help="Copied into a new joining plan. A manager changes them for one person.">
      <h3 className="text-sm font-semibold">First week</h3>
      {d.firstWeek.map((w, at) => (
        <div key={w.id} className="grid min-w-0 gap-2 sm:grid-cols-[7rem_minmax(0,1fr)_10rem_auto]">
          <select aria-label={`Day of line ${at + 1}`} className={HR_SELECT_CLASS} disabled={locked} value={w.day} onChange={(e) => week(at, { day: Number(e.target.value) })}>
            {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{`Day ${n}`}</option>)}
          </select>
          <Input aria-label={`What happens, line ${at + 1}`} className="min-h-[44px]" maxLength={120} disabled={locked} value={w.title} onChange={(e) => week(at, { title: e.target.value })} />
          <select aria-label={`With, line ${at + 1}`} className={HR_SELECT_CLASS} disabled={locked} value={w.who ?? ""} onChange={(e) => week(at, { who: (e.target.value || null) as "MANAGER" | "BUDDY" | null })}>
            <option value="">With nobody</option>
            <option value="MANAGER">With the manager</option>
            <option value="BUDDY">With the buddy</option>
          </select>
          <Remove label={`Remove line ${at + 1}`} disabled={locked} onClick={() => set({ firstWeek: d.firstWeek.filter((_, i) => i !== at) })} />
        </div>
      ))}
      <Add label="Add a line" disabled={locked || d.firstWeek.length >= HR_FIRST_WEEK_MAX} onClick={() => set({ firstWeek: [...d.firstWeek, { id: newItemId(), day: 1, title: "", who: null }] })} />
      <h3 className="text-sm font-semibold">30, 60 and 90 day goals</h3>
      {d.goals.map((g, at) => (
        <div key={g.id} className="grid min-w-0 gap-2 sm:grid-cols-[7rem_minmax(0,1fr)_auto]">
          <select aria-label={`Due day of goal ${at + 1}`} className={HR_SELECT_CLASS} disabled={locked} value={g.dueDay} onChange={(e) => goal(at, { dueDay: Number(e.target.value) as 30 })}>
            {hrGoalDays.map((n) => <option key={n} value={n}>{`${n} days`}</option>)}
          </select>
          <Input aria-label={`Goal ${at + 1}`} className="min-h-[44px]" maxLength={200} disabled={locked} value={g.title} onChange={(e) => goal(at, { title: e.target.value })} />
          <Remove label={`Remove goal ${at + 1}`} disabled={locked} onClick={() => set({ goals: d.goals.filter((_, i) => i !== at) })} />
        </div>
      ))}
      <Add label="Add a goal" disabled={locked || d.goals.length >= HR_JOINING_GOALS_MAX} onClick={() => set({ goals: [...d.goals, { id: newItemId(), dueDay: 30, title: "" }] })} />
    </Card>
  );
}

const EMPTY_OFFICE = { address: "", hours: "", bring: "", contact: "" };

function OfficesCard({ d, set, locked, view }: Readonly<SectionProps>) {
  const general = d.offices.some((o) => o.siteId === null);
  const rows = general ? d.offices : [{ siteId: null, ...EMPTY_OFFICE }, ...d.offices];
  const edit = (siteId: string | null, patch: Partial<typeof EMPTY_OFFICE>) => set({ offices: rows.map((o) => (o.siteId === siteId ? { ...o, ...patch } : o)) });
  const free = view.sites.filter((s) => !d.offices.some((o) => o.siteId === s.id));
  const nameOf = (siteId: string | null) => (siteId === null ? "Everybody" : (view.sites.find((s) => s.id === siteId)?.name ?? "A site"));
  return (
    <Card title="Office information" help="Shown to joiners. A site's own entry replaces the general one.">
      {rows.map((o) => (
        <fieldset key={o.siteId ?? "all"} className="grid min-w-0 gap-2 rounded-lg border border-border p-3">
          <legend className="px-1 text-sm font-semibold">{nameOf(o.siteId)}</legend>
          <HrField label="Address">{(p) => <Textarea {...p} rows={2} maxLength={400} disabled={locked} value={o.address} onChange={(e) => edit(o.siteId, { address: e.target.value })} />}</HrField>
          <HrField label="Office hours">{(p) => <Input {...p} className="min-h-[44px]" maxLength={200} disabled={locked} value={o.hours} onChange={(e) => edit(o.siteId, { hours: e.target.value })} />}</HrField>
          <HrField label="What to bring">{(p) => <Textarea {...p} rows={2} maxLength={500} disabled={locked} value={o.bring} onChange={(e) => edit(o.siteId, { bring: e.target.value })} />}</HrField>
          <HrField label="Contact" help="Shown to joiners.">{(p) => <Input {...p} className="min-h-[44px]" maxLength={200} disabled={locked} value={o.contact} onChange={(e) => edit(o.siteId, { contact: e.target.value })} />}</HrField>
          {o.siteId !== null && <Button type="button" variant="ghost" className="min-h-[44px] justify-self-start" disabled={locked} aria-label={`Remove ${nameOf(o.siteId)}`} onClick={() => set({ offices: rows.filter((x) => x.siteId !== o.siteId) })}>Remove</Button>}
        </fieldset>
      ))}
      {free.length > 0 && <AddMenu label="Add information for a site" items={free} disabled={locked} onChoose={(siteId) => set({ offices: [...rows, { siteId, ...EMPTY_OFFICE }] })} />}
    </Card>
  );
}

function GuidesCard({ d, set, locked }: Readonly<SectionProps>) {
  const edit = (at: number, patch: Partial<Draft["guides"][number]>) => set({ guides: d.guides.map((g, i) => (i === at ? { ...g, ...patch } : g)) });
  return (
    <Card title="Guides" help="Plain text. An AI answer on the joiner's page may only come from these and the office information.">
      {d.guides.map((g, at) => (
        <fieldset key={g.id} className="grid min-w-0 gap-2 rounded-lg border border-border p-3">
          <legend className="sr-only">{`Guide ${at + 1}`}</legend>
          <HrField label="Name">{(p) => <Input {...p} className="min-h-[44px]" maxLength={80} disabled={locked} value={g.title} onChange={(e) => edit(at, { title: e.target.value })} />}</HrField>
          <HrField label="Text">{(p) => <Textarea {...p} rows={5} maxLength={8000} disabled={locked} value={g.body} onChange={(e) => edit(at, { body: e.target.value })} />}</HrField>
          <Button type="button" variant="ghost" className="min-h-[44px] justify-self-start" disabled={locked} aria-label={`Remove guide ${at + 1}`} onClick={() => set({ guides: d.guides.filter((_, i) => i !== at) })}>Remove</Button>
        </fieldset>
      ))}
      <Add label="Add a guide" disabled={locked || d.guides.length >= HR_JOINING_GUIDES_MAX} onClick={() => set({ guides: [...d.guides, { id: newItemId(), title: "", body: "" }] })} />
    </Card>
  );
}

function LettersCard({ d, set, locked }: Readonly<SectionProps>) {
  const edit = (id: string, patch: Partial<Draft["letterTemplates"][number]>) => set({ letterTemplates: d.letterTemplates.map((t) => (t.id === id ? { ...t, ...patch } : t)) });
  return (
    <Card title="Letters" help="Ask your counsel to confirm what an appointment letter must state where your company works.">
      <HrField label="Company address">{(p) => <Textarea {...p} rows={2} maxLength={400} disabled={locked} value={d.companyAddress} onChange={(e) => set({ companyAddress: e.target.value })} />}</HrField>
      <HrField label="Labour Identification Number">{(p) => <Input {...p} className="min-h-[44px]" maxLength={40} disabled={locked} value={d.labourId} onChange={(e) => set({ labourId: e.target.value })} />}</HrField>
      <p className="text-sm text-muted-foreground">{"Text between [[ and ]] is left out when one of its values is not known. Example: [[Your employee code was {{employeeCode}}.]]"}</p>
      {d.letterTemplates.map((t) => (
        <details key={t.id} className="min-w-0 rounded-lg border border-border p-3">
          <summary className="focus-ring min-h-[44px] cursor-pointer text-sm font-semibold">{`${HR_STAFF_LETTER_KIND_LABELS[t.kind]}: ${t.name || "Unnamed"}`}</summary>
          <div className="grid min-w-0 gap-2 pt-2">
            <HrField label="Name">{(p) => <Input {...p} className="min-h-[44px]" maxLength={60} disabled={locked} value={t.name} onChange={(e) => edit(t.id, { name: e.target.value })} />}</HrField>
            <HrField label="Text">{(p) => <Textarea {...p} rows={8} maxLength={12000} disabled={locked} value={t.body} onChange={(e) => edit(t.id, { body: e.target.value })} />}</HrField>
            <Button type="button" variant="ghost" className="min-h-[44px] justify-self-start" disabled={locked || d.letterTemplates.filter((x) => x.kind === t.kind).length <= 1} onClick={() => set({ letterTemplates: d.letterTemplates.filter((x) => x.id !== t.id) })}>Remove template</Button>
          </div>
        </details>
      ))}
      <AddMenu
        label="Add a template"
        items={hrStaffLetterKinds.map((k) => ({ id: k, name: HR_STAFF_LETTER_KIND_LABELS[k] }))}
        disabled={locked || d.letterTemplates.length >= 30}
        onChoose={(chosen) => {
          const kind = chosen as HrStaffLetterKind;
          set({ letterTemplates: [...d.letterTemplates, { id: newItemId(), kind, name: "New template", body: d.letterTemplates.find((t) => t.kind === kind)?.body ?? "" }] });
        }}
      />
    </Card>
  );
}

function offReason(status: ReturnType<typeof useHrmsStatus>): string | null {
  if (!status) return null;
  if (!status.enabled.onboarding) return "Onboarding is off, so these settings cannot be changed. Switch it on in Modules first.";
  return null;
}

function Editor({ view, readOnly, reload }: Readonly<{ view: HrJoiningSettingsView; readOnly: boolean; reload: () => Promise<unknown> }>) {
  const qc = useQueryClient();
  const off = offReason(useHrmsStatus());
  const locked = readOnly || off !== null;
  const [saved] = useState(() => joiningInput(view));
  const [d, setD] = useState(saved);
  const write = useHrWrite<HrJoiningSettingsView>("Could not save. Try again.");
  const set: SetDraft = (patch) => setD((now) => ({ ...now, ...patch }));
  const dirty = JSON.stringify(d) !== JSON.stringify(saved);
  const submit = () => {
    // Offices left completely empty are not sent.
    const offices = d.offices.filter((o) => [o.address, o.hours, o.bring, o.contact].some((v) => v.trim() !== ""));
    const parsed = hrJoiningSettingsInputSchema.safeParse({ ...d, offices, rules: Object.fromEntries(EMPLOYMENT_TYPE_OPTIONS.map(([t]) => [t, d.rules[t]])) });
    if (!parsed.success) {
      const [path, message] = Object.entries(fieldErrors(parsed.error.issues))[0] ?? ["", "Check the fields."];
      return write.setProblem(path ? `${message} (${path})` : message);
    }
    write.run(() => hrJoiningApi.saveSettings(parsed.data), (next) => {
      toast.success("Saved");
      qc.setQueryData(HR_JOINING_SETTINGS_KEY, next);
    });
  };
  const props = { d, set, locked, view };
  return (
    <div className="grid min-w-0 gap-4">
      {off && <HrReadOnlyNote>{off}</HrReadOnlyNote>}
      {view.problems.length > 0 && (
        <ul className="grid gap-1 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
          {view.problems.map((p) => <li key={p}>{p}</li>)}
        </ul>
      )}
      <PortalCard {...props} />
      <RulesCard {...props} />
      <PlanDefaults {...props} />
      <OfficesCard {...props} />
      <GuidesCard {...props} />
      <LettersCard {...props} />
      <p className="text-xs text-muted-foreground">{`${PHOTO_CHECK[view.photoCheck]} ${view.aiAnswers ? "AI answers to joiners are on." : "AI answers to joiners are off."}`}</p>
      <HrProblem text={write.problem} onReload={write.conflict ? () => { write.clear(); runInBackground(reload()); } : undefined} />
      <Button className="min-h-[44px] justify-self-start" disabled={locked || !dirty || write.pending} onClick={submit}>
        <Save className="mr-2 h-4 w-4" aria-hidden="true" />
        {write.pending ? "Saving..." : "Save"}
      </Button>
    </div>
  );
}
