/**
 * HR settings, Hiring (hr:config): pipelines and their stages, rejection reasons, sources, the careers page and how long
 * candidates are kept. One versioned row, saved as a whole. An item in use can be renamed or archived, not removed.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ArchiveRestore, ArrowDown, ArrowUp, Plus, Save, Trash2 } from "lucide-react";
import { useState } from "react";
import { canConfigureHrms, hrHiringSettingsInputSchema, hrStageKinds, type HrHiringListItem, type HrHiringSettingsInput, type HrHiringSettingsView, type HrPipelineStage, type HrStageKind } from "@timesheet/shared";
import { accentScope, DEFAULT_ACCENT } from "../../lib/careers-accent";
import { moveItem, newItemId, toHiringSettingsInput } from "../../lib/hr-hiring";
import { fieldErrors } from "../../lib/hr-organisation";
import { serverMessage } from "../../lib/payroll";
import { HR_HIRING_KEY, HR_HIRING_SETTINGS_KEY, hrHiringApi } from "../../services/hr-hiring-api";
import { runInBackground } from "../../lib/run-in-background";
import { useHrmsStatus } from "../../lib/use-hrms";
import { useAuthStore } from "../../store/auth";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { revealProps } from "./ui";
import { HrField, HrLoadError, HrReadOnlyNote, HR_CARD_CLASS, HR_SELECT_CLASS } from "./hr-org-ui";
import { HrToggleRow } from "./HrSupportSettingsShared";

const KIND_LABELS: Record<HrStageKind, string> = { APPLIED: "Applied", SCREENING: "Screening", INTERVIEW: "Interview", OFFER: "Offer", HIRED: "Hired" };
type Pipeline = HrHiringSettingsInput["pipelines"][number];
type Errors = Record<string, string>;

/** Why nothing here can be saved just now: the API takes these settings only while Hiring is on. */
function offReason(status: ReturnType<typeof useHrmsStatus>): string | null {
  if (!status) return null;
  if (!status.enabled.core) return "People (HR) is off, so these settings cannot be changed. Switch it on in Modules first.";
  if (!status.enabled.hiring) return "Hiring is off, so these settings cannot be changed. Switch it on in Modules first.";
  return null;
}

export function HrHiringSettings({ readOnly }: Readonly<{ readOnly: boolean }>) {
  const user = useAuthStore((s) => s.user);
  const settings = useQuery({ queryKey: HR_HIRING_SETTINGS_KEY, queryFn: hrHiringApi.settings, enabled: canConfigureHrms(user), refetchOnWindowFocus: false, retry: false });
  if (!canConfigureHrms(user)) return <HrReadOnlyNote>Hiring settings need the HR configuration permission.</HrReadOnlyNote>;
  if (settings.isLoading) return <Skeleton className="h-64 w-full" />;
  if (settings.isError || !settings.data) return <HrLoadError error={settings.error} fallback="The hiring settings could not be loaded." onRetry={() => settings.refetch()} />;
  // A new version means somebody saved: the form starts again from what is stored.
  return <Editor key={settings.data.version} view={settings.data} readOnly={readOnly} reload={() => settings.refetch()} />;
}

function Editor({ view, readOnly, reload }: Readonly<{ view: HrHiringSettingsView; readOnly: boolean; reload: () => Promise<unknown> }>) {
  const qc = useQueryClient();
  const off = offReason(useHrmsStatus());
  const locked = readOnly || off !== null;
  const [saved] = useState(() => toHiringSettingsInput(view));
  const [d, setD] = useState(saved);
  const [errors, setErrors] = useState<Errors>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const set = (patch: Partial<HrHiringSettingsInput>) => setD((now) => ({ ...now, ...patch }));
  const dirty = JSON.stringify(d) !== JSON.stringify(saved);

  const save = useMutation({
    mutationFn: (input: HrHiringSettingsInput) => hrHiringApi.saveSettings(input),
    onSuccess: (next) => {
      toast.success("Saved");
      qc.setQueryData(HR_HIRING_SETTINGS_KEY, next);
      runInBackground(qc.invalidateQueries({ queryKey: HR_HIRING_KEY }));
    },
    onError: (err: unknown) => {
      setProblem(serverMessage(err, "Could not save. Try again."));
      setConflict((err as { response?: { data?: { code?: string } } })?.response?.data?.code === "HR_HIRING_SETTINGS_CHANGED");
    }
  });
  const submit = () => {
    setProblem(null);
    setConflict(false);
    const parsed = hrHiringSettingsInputSchema.safeParse(d);
    if (parsed.success) {
      setErrors({});
      save.mutate(parsed.data);
      return;
    }
    const found = fieldErrors(parsed.error.issues);
    setErrors(found);
    setProblem(Object.values(found)[0] ?? "Check the fields.");
  };
  const limit = view.maxOpenJobs === null ? "No limit on your plan." : `Your plan allows ${view.maxOpenJobs}.`;
  const saveButton = (
    <Button className="min-h-[44px]" disabled={locked || !dirty || save.isPending} onClick={submit}>
      <Save className="mr-2 h-4 w-4" aria-hidden="true" />
      {save.isPending ? "Saving..." : "Save"}
    </Button>
  );
  const pipelinePatch = (index: number, patch: Partial<Pipeline>) => set({ pipelines: d.pipelines.map((p, i) => (i === index ? { ...p, ...patch } : p)) });

  return (
    <div className="grid min-w-0 gap-4 motion-safe:animate-fade-in">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
                    <p className="text-sm text-muted-foreground">{`Open jobs: ${view.openJobs}. ${limit} Jobs on hold count.`}</p>
        </div>
        {!readOnly && saveButton}
      </div>
      {readOnly && <HrReadOnlyNote>You can see these settings but not change them.</HrReadOnlyNote>}
      {!readOnly && off && <HrReadOnlyNote>{off}</HrReadOnlyNote>}
      <fieldset disabled={locked} className="grid min-w-0 gap-4">
        <section aria-label="Pipelines" {...revealProps(0, HR_CARD_CLASS)}>
          <h3 className="text-sm font-semibold">Pipelines and stages</h3>
          <p className="text-xs text-muted-foreground">A job copies its stages when it opens, so changes here never touch open jobs.</p>
          {d.pipelines.map((p, i) => (
            <PipelineEditor key={p.id} pipeline={p} index={i} used={view.used.pipelines.includes(p.id)} onChange={(patch) => pipelinePatch(i, patch)} onRemove={() => set({ pipelines: d.pipelines.filter((x) => x.id !== p.id) })} />
          ))}
          {errors.pipelines && <p role="alert" className="text-sm text-destructive">{errors.pipelines}</p>}
          <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={d.pipelines.length >= 10} onClick={() => set({ pipelines: [...d.pipelines, newPipeline(d.pipelines.length + 1)] })}>
            <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Add a pipeline
          </Button>
        </section>
        <ListEditor order={1} title="Reasons for not selecting" one="reason" items={d.rejectionReasons} used={view.used.rejectionReasons} error={errors.rejectionReasons} onChange={(rejectionReasons) => set({ rejectionReasons })} />
        <ListEditor order={2} title="Your own sources" one="source" help="Careers page, Referral, Added by hand and Import are always there." items={d.sources} used={view.used.sources} error={errors.sources} onChange={(sources) => set({ sources })} />
        <CareersSettings value={d.careers} filesReady={view.filesReady} errors={errors} onChange={(patch) => set({ careers: { ...d.careers, ...patch } })} />
        <section aria-label="Keeping candidates" {...revealProps(4, HR_CARD_CLASS)}>
          <h3 className="text-sm font-semibold">Keeping candidates</h3>
          <div className="grid min-w-0 gap-3 sm:grid-cols-3">
            <Days label="Keep for (days after the job closes)" value={d.candidateRetentionDays} error={errors.candidateRetentionDays} onChange={(candidateRetentionDays) => set({ candidateRetentionDays })} />
            <Days label="Talent pool (days)" value={d.talentPoolDays} error={errors.talentPoolDays} onChange={(talentPoolDays) => set({ talentPoolDays })} />
            <Days label="Apply again after (days)" value={d.reapplyDays} error={errors.reapplyDays} onChange={(reapplyDays) => set({ reapplyDays })} />
          </div>
        </section>
      </fieldset>
      {problem && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/30 p-3">
          <p role="alert" className="min-w-0 break-words text-sm text-destructive">{problem}</p>
          {conflict && <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(reload())}>Load the latest</Button>}
        </div>
      )}
      {!readOnly && (
        <div className="sticky bottom-[var(--phone-nav,calc(env(safe-area-inset-bottom)+4.5rem))] z-10 -mx-1 flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card/95 py-2 pl-3 pr-16 shadow-md backdrop-blur lg:bottom-0 lg:pr-3">
          {saveButton}
          <span role="status" className="text-xs text-muted-foreground">{dirty ? "You have unsaved changes." : ""}</span>
        </div>
      )}
    </div>
  );
}

function newPipeline(n: number): Pipeline {
  const stage = (name: string, kind: HrStageKind, replyDays: number | null): HrPipelineStage => ({ id: newItemId(), name, kind, replyDays });
  return { id: newItemId(), name: `Pipeline ${n}`, archived: false, stages: [stage("Applied", "APPLIED", 5), stage("Interview", "INTERVIEW", 7), stage("Hired", "HIRED", null)] };
}

function PipelineEditor({ pipeline, index, used, onChange, onRemove }: Readonly<{ pipeline: Pipeline; index: number; used: boolean; onChange: (patch: Partial<Pipeline>) => void; onRemove: () => void }>) {
  const stages = pipeline.stages;
  const stagePatch = (at: number, patch: Partial<HrPipelineStage>) => onChange({ stages: stages.map((s, i) => (i === at ? { ...s, ...patch } : s)) });
  // The first and last stage are fixed in place: applications arrive in one and end in the other.
  const fixed = (at: number) => at === 0 || at === stages.length - 1;
  return (
    <div className="grid min-w-0 gap-2 rounded-lg border border-border p-3">
      <div className="flex min-w-0 flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1">
          <HrField label={`Pipeline ${index + 1} name`} required>{(p) => <Input {...p} className="min-h-[44px]" maxLength={60} value={pipeline.name} onChange={(e) => onChange({ name: e.target.value })} />}</HrField>
        </div>
        {pipeline.archived && <Badge variant="muted">Archived</Badge>}
        <Button type="button" variant="ghost" className="min-h-[44px]" onClick={() => onChange({ archived: !pipeline.archived })}>{pipeline.archived ? "Use again" : "Archive"}</Button>
        {used ? (
          // Holds the place of Remove, so names line up from one pipeline to the next.
          <span aria-hidden="true" className="invisible px-4 text-sm font-semibold">Remove</span>
        ) : (
          <Button type="button" variant="ghost" className="min-h-[44px]" onClick={onRemove}>Remove</Button>
        )}
      </div>
      <ol aria-label={`Stages of ${pipeline.name}`} className="grid min-w-0 gap-2">
        {stages.map((s, i) => (
          <li key={s.id} className="grid min-w-0 items-end gap-2 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_6rem_auto]">
            <div className="grid min-w-0 gap-1">
              <Label htmlFor={`hr-stage-name-${s.id}`}>{`Stage ${i + 1}`}</Label>
              <Input id={`hr-stage-name-${s.id}`} className="min-h-[44px]" maxLength={40} value={s.name} onChange={(e) => stagePatch(i, { name: e.target.value })} />
            </div>
            <div className="grid min-w-0 gap-1">
              <Label htmlFor={`hr-stage-kind-${s.id}`}>Means</Label>
              <select id={`hr-stage-kind-${s.id}`} className={HR_SELECT_CLASS} disabled={fixed(i)} value={s.kind} onChange={(e) => stagePatch(i, { kind: e.target.value as HrStageKind })}>
                {hrStageKinds.filter((k) => fixed(i) || (k !== "APPLIED" && k !== "HIRED")).map((k) => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}
              </select>
            </div>
            <div className="grid min-w-0 gap-1">
              <Label htmlFor={`hr-stage-days-${s.id}`}>Reply days</Label>
              <Input id={`hr-stage-days-${s.id}`} className="min-h-[44px]" type="number" inputMode="numeric" min={1} max={60} placeholder="Never" value={s.replyDays ?? ""} onChange={(e) => stagePatch(i, { replyDays: e.target.value === "" ? null : Number(e.target.value) })} />
            </div>
            <div className="flex gap-1">
              <Button type="button" variant="ghost" className="min-h-[44px] min-w-[44px] px-0" aria-label={`Move ${s.name} up`} disabled={fixed(i) || i === 1} onClick={() => onChange({ stages: moveItem(stages, i, -1) })}><ArrowUp className="h-4 w-4" aria-hidden="true" /></Button>
              <Button type="button" variant="ghost" className="min-h-[44px] min-w-[44px] px-0" aria-label={`Move ${s.name} down`} disabled={fixed(i) || i === stages.length - 2} onClick={() => onChange({ stages: moveItem(stages, i, 1) })}><ArrowDown className="h-4 w-4" aria-hidden="true" /></Button>
              <Button type="button" variant="ghost" className="min-h-[44px] min-w-[44px] px-0" aria-label={`Remove ${s.name}`} disabled={fixed(i) || stages.length <= 3} onClick={() => onChange({ stages: stages.filter((x) => x.id !== s.id) })}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
            </div>
          </li>
        ))}
      </ol>
      <Button
        type="button"
        variant="outline"
        className="min-h-[44px] justify-self-start"
        disabled={stages.length >= 12}
        onClick={() => onChange({ stages: [...stages.slice(0, -1), { id: newItemId(), name: "", kind: "INTERVIEW", replyDays: 5 }, ...stages.slice(-1)] })}
      >
        <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
        Add a stage
      </Button>
    </div>
  );
}

function ListEditor({ order, title, one, help, items, used, error, onChange }: Readonly<{ order: number; title: string; one: string; help?: string; items: HrHiringListItem[]; used: string[]; error?: string; onChange: (next: HrHiringListItem[]) => void }>) {
  const patch = (at: number, change: Partial<HrHiringListItem>) => onChange(items.map((x, i) => (i === at ? { ...x, ...change } : x)));
  return (
    <section aria-label={title} {...revealProps(order, HR_CARD_CLASS)}>
      <h3 className="text-sm font-semibold">{title}</h3>
      {help && <p className="text-xs text-muted-foreground">{help}</p>}
      <ul className="grid min-w-0 gap-2">
        {items.map((item, i) => (
          <li key={item.id} className="flex min-w-0 items-center gap-1">
            <Input aria-label={`${title} ${i + 1}`} className="min-h-[44px] min-w-0 flex-1" maxLength={60} value={item.name} onChange={(e) => patch(i, { name: e.target.value })} />
            {item.archived && <Badge variant="muted">Archived</Badge>}
            <Button type="button" variant="ghost" className="min-h-[44px] min-w-[44px] px-0" aria-label={item.archived ? `Use ${item.name} again` : `Archive ${item.name}`} onClick={() => patch(i, { archived: !item.archived })}>
              {item.archived ? <ArchiveRestore className="h-4 w-4" aria-hidden="true" /> : <Archive className="h-4 w-4" aria-hidden="true" />}
            </Button>
            {used.includes(item.id) ? (
              <span aria-hidden="true" data-row-spacer="" className="w-[44px] shrink-0" />
            ) : (
              <Button type="button" variant="ghost" className="min-h-[44px] min-w-[44px] px-0" aria-label={`Remove ${item.name}`} onClick={() => onChange(items.filter((x) => x.id !== item.id))}>
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </Button>
            )}
          </li>
        ))}
      </ul>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={items.length >= 30} onClick={() => onChange([...items, { id: newItemId(), name: "", archived: false }])}>
        <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
        {`Add a ${one}`}
      </Button>
    </section>
  );
}

function CareersSettings({ value, filesReady, errors, onChange }: Readonly<{ value: HrHiringSettingsInput["careers"]; filesReady: boolean; errors: Errors; onChange: (patch: Partial<HrHiringSettingsInput["careers"]>) => void }>) {
  const link = `${window.location.origin}/careers`;
  return (
    <section aria-label="Careers page" {...revealProps(3, HR_CARD_CLASS)}>
      <h3 className="text-sm font-semibold">Careers page</h3>
      <HrToggleRow id="hr-careers-on" hintId="hr-careers-on-help" label="Careers page is on" hint={filesReady ? "Open jobs marked for the careers page are listed for anyone." : "Set up the HR encryption keys first, so résumés can be stored."} checked={value.enabled} disabled={!filesReady && !value.enabled} onChange={(enabled) => onChange({ enabled })} />
      {value.enabled && (
        <p className="break-all text-sm">
          <a href={link} target="_blank" rel="noreferrer" className="focus-ring inline-flex min-h-[44px] items-center rounded-sm text-primary underline underline-offset-2">{link}</a>
        </p>
      )}
      <HrField label="Contact email" error={errors["careers.contactEmail"]} help="Optional. Public: anyone can see it on the careers page, and it is in emails to candidates. Use a shared mailbox, not a person's own.">
        {(p) => <Input {...p} type="email" className="min-h-[44px]" autoComplete="off" value={value.contactEmail ?? ""} onChange={(e) => onChange({ contactEmail: e.target.value })} />}
      </HrField>
      <HrField label="Headline" error={errors["careers.headline"]}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={120} value={value.headline} onChange={(e) => onChange({ headline: e.target.value })} />}</HrField>
      <HrField label="Introduction" error={errors["careers.intro"]}>{(p) => <Textarea {...p} rows={3} maxLength={1000} value={value.intro} onChange={(e) => onChange({ intro: e.target.value })} />}</HrField>
      <HrField label="How we hire" error={errors["careers.process"]} help="Shown on each job.">{(p) => <Textarea {...p} rows={3} maxLength={1000} value={value.process} onChange={(e) => onChange({ process: e.target.value })} />}</HrField>
      <AccentPicker value={value.accent ?? ""} error={errors["careers.accent"]} onChange={(accent) => onChange({ accent })} />
      <HrField label="Candidate privacy notice" error={errors["careers.privacyNotice"]} help="Candidates must accept it. Needed before the page can be on.">{(p) => <Textarea {...p} rows={6} maxLength={10_000} value={value.privacyNotice} onChange={(e) => onChange({ privacyNotice: e.target.value })} />}</HrField>
    </section>
  );
}

/** The careers page's colour. A colour input cannot be empty, so "no colour" is its own button. */
function AccentPicker({ value, error, onChange }: Readonly<{ value: string; error?: string; onChange: (next: string) => void }>) {
  const scope = accentScope(value);
  return (
    <div className="grid min-w-0 gap-2">
      <HrField label="Colour" error={error} help={value ? "Used for buttons and links on the careers page." : "Using the default colour."}>
        {(p) => (
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            <input {...p} type="color" className="focus-ring h-[44px] w-16 cursor-pointer rounded-md border border-input bg-background p-1 disabled:opacity-60" value={value || DEFAULT_ACCENT} onChange={(e) => onChange(e.target.value)} />
            <span data-accent-preview="" className={scope.className} style={scope.style}>
              <span className="inline-flex min-h-[32px] items-center rounded-md bg-primary px-3 text-sm font-semibold text-primary-foreground">Preview</span>
            </span>
            {value && (
              <Button type="button" variant="ghost" className="min-h-[44px]" onClick={() => onChange("")}>
                Use the default colour
              </Button>
            )}
          </div>
        )}
      </HrField>
    </div>
  );
}

function Days({ label, value, error, onChange }: Readonly<{ label: string; value: number; error?: string; onChange: (next: number) => void }>) {
  return (
    <HrField label={label} required error={error}>
      {(p) => <Input {...p} className="min-h-[44px]" type="number" inputMode="numeric" value={Number.isNaN(value) ? "" : value} onChange={(e) => onChange(e.target.value === "" ? Number.NaN : Number(e.target.value))} />}
    </HrField>
  );
}
