/**
 * HR settings, Performance (hr:config): rating scales, competencies, goal categories, weights, reminders and who may
 * read published reviews. One versioned row, saved as a whole. Defaults are filled in, so nothing has to be set up.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Save, Trash2 } from "lucide-react";
import { useState } from "react";
import { canConfigureHrms, HR_PERF_LEVELS, hrPerfSettingsInputSchema, type HrPerfCompetency, type HrPerfScale, type HrPerfSettingsInput, type HrPerfSettingsView } from "@timesheet/shared";
import { newItemId } from "../../lib/hr-hiring";
import { fieldErrors } from "../../lib/hr-organisation";
import { serverMessage } from "../../lib/payroll";
import { runInBackground } from "../../lib/run-in-background";
import { isStale } from "../../lib/hr-perf";
import { useHrmsStatus } from "../../lib/use-hrms";
import { HR_PERF_SETTINGS_KEY, hrPerfApi, refreshPerf } from "../../services/hr-perf-api";
import { useAuthStore } from "../../store/auth";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { revealProps } from "./ui";
import { HrField, HrLoadError, HrReadOnlyNote, HR_CARD_CLASS } from "./hr-org-ui";
import { HrToggleRow } from "./HrSupportSettingsShared";

type Errors = Record<string, string>;

export function HrPerfSettings({ readOnly }: Readonly<{ readOnly: boolean }>) {
  const user = useAuthStore((s) => s.user);
  const settings = useQuery({ queryKey: HR_PERF_SETTINGS_KEY, queryFn: hrPerfApi.settings, enabled: canConfigureHrms(user), refetchOnWindowFocus: false, retry: false });
  if (!canConfigureHrms(user)) return <HrReadOnlyNote>Performance settings need the HR configuration permission.</HrReadOnlyNote>;
  if (settings.isLoading) return <Skeleton className="h-64 w-full" />;
  if (settings.isError || !settings.data) return <HrLoadError error={settings.error} fallback="The performance settings could not be loaded." onRetry={() => settings.refetch()} />;
  return <Editor key={settings.data.version} view={settings.data} readOnly={readOnly} reload={() => settings.refetch()} />;
}

function toInput(view: HrPerfSettingsView): HrPerfSettingsInput {
  const { version, scales, competencies, goalCategories, defaultGoalsWeight, reminders, hrReadsPublished } = view;
  return { version, scales, competencies, goalCategories, defaultGoalsWeight, reminders, hrReadsPublished };
}

function Editor({ view, readOnly, reload }: Readonly<{ view: HrPerfSettingsView; readOnly: boolean; reload: () => Promise<unknown> }>) {
  const qc = useQueryClient();
  const status = useHrmsStatus();
  const off = status && !(status.enabled.core && status.enabled.performance) ? "Performance is off, so these settings cannot be changed. Switch it on in Modules first." : null;
  const locked = readOnly || off !== null;
  const [saved] = useState(() => toInput(view));
  const [d, setD] = useState(saved);
  const [errors, setErrors] = useState<Errors>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const set = (patch: Partial<HrPerfSettingsInput>) => setD((now) => ({ ...now, ...patch }));
  const dirty = JSON.stringify(d) !== JSON.stringify(saved);
  const save = useMutation({
    mutationFn: (input: HrPerfSettingsInput) => hrPerfApi.saveSettings(input),
    onSuccess: (next) => {
      toast.success("Saved");
      qc.setQueryData(HR_PERF_SETTINGS_KEY, next);
      refreshPerf(qc);
    },
    onError: (err: unknown) => {
      setProblem(serverMessage(err, "Could not save. Try again."));
      setConflict(isStale(err));
    }
  });
  const submit = () => {
    setProblem(null);
    setConflict(false);
    // A blank line in the categories box is not a category.
    const parsed = hrPerfSettingsInputSchema.safeParse({ ...d, goalCategories: d.goalCategories.map((c) => c.trim()).filter(Boolean) });
    const found = parsed.success ? {} : fieldErrors(parsed.error.issues);
    setErrors(found);
    if (parsed.success) save.mutate(parsed.data);
    else setProblem(Object.values(found)[0] ?? "Check the fields.");
  };
  const saveButton = (
    <Button className="min-h-[44px]" disabled={locked || !dirty || save.isPending} onClick={submit}>
      <Save className="mr-2 h-4 w-4" aria-hidden="true" />
      {save.isPending ? "Saving..." : "Save"}
    </Button>
  );
  return (
    <div className="grid min-w-0 gap-4 motion-safe:animate-fade-in">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
                    <p className="text-sm text-muted-foreground">Used when a cycle opens. Changes never touch a cycle that is already open.</p>
        </div>
        {!readOnly && saveButton}
      </div>
      {readOnly && <HrReadOnlyNote>You can see these settings but not change them.</HrReadOnlyNote>}
      {!readOnly && off && <HrReadOnlyNote>{off}</HrReadOnlyNote>}
      <fieldset disabled={locked} className="grid min-w-0 gap-4">
        <section aria-label="Rating scales" {...revealProps(0, HR_CARD_CLASS)}>
          <h3 className="text-sm font-semibold">Rating scales</h3>
          {d.scales.map((scale, i) => (
            <ScaleEditor key={scale.id} scale={scale} index={i} errors={errors} removable={!view.scales.some((s) => s.id === scale.id)} onChange={(next) => set({ scales: d.scales.map((s) => (s.id === scale.id ? next : s)) })} onRemove={() => set({ scales: d.scales.filter((s) => s.id !== scale.id) })} />
          ))}
          {errors.scales && <p role="alert" className="text-sm text-destructive">{errors.scales}</p>}
          <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={d.scales.length >= 10} onClick={() => set({ scales: [...d.scales, { id: newItemId(), name: "", archived: false, levels: [{ label: "Below", description: "" }, { label: "Meets", description: "" }, { label: "Above", description: "" }], guide: null }] })}>
            <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Add a scale
          </Button>
        </section>
        <Competencies value={d.competencies} grades={view.grades} stored={view.competencies} errors={errors} onChange={(competencies) => set({ competencies })} />
        <section aria-label="Goals" {...revealProps(2, HR_CARD_CLASS)}>
          <h3 className="text-sm font-semibold">Goals</h3>
          <HrField label="Goal categories" error={errors.goalCategories} help="One on each line. Suggested when a goal is written.">
            {(p) => <Textarea {...p} rows={5} value={d.goalCategories.join("\n")} onChange={(e) => set({ goalCategories: e.target.value.split("\n") })} />}
          </HrField>
          <HrField label="Goals count for (%) in a new cycle" error={errors.defaultGoalsWeight} help="Competencies get the rest.">
            {(p) => <Input {...p} className="min-h-[44px] sm:w-32" type="number" min={0} max={100} value={d.defaultGoalsWeight} onChange={(e) => set({ defaultGoalsWeight: Math.round(Number(e.target.value) || 0) })} />}
          </HrField>
        </section>
        <section aria-label="Reminders and reading" {...revealProps(3, HR_CARD_CLASS)}>
          <h3 className="text-sm font-semibold">Reminders and reading</h3>
          <HrToggleRow id="perf-reminders" label="Remind people of due dates" checked={d.reminders.enabled} onChange={(enabled) => set({ reminders: { ...d.reminders, enabled } })} />
          <HrField label="First reminder, days before" error={errors["reminders.daysBefore"]} help="0 = only on the day.">
            {(p) => <Input {...p} className="min-h-[44px] sm:w-32" type="number" min={0} max={30} value={d.reminders.daysBefore} onChange={(e) => set({ reminders: { ...d.reminders, daysBefore: Math.round(Number(e.target.value) || 0) } })} />}
          </HrField>
          <HrToggleRow id="perf-hr-reads" label="People with HR view access may read single reviews after publishing" checked={d.hrReadsPublished} onChange={(hrReadsPublished) => set({ hrReadsPublished })} />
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

function ScaleEditor({ scale, index, errors, removable, onChange, onRemove }: Readonly<{ scale: HrPerfScale; index: number; errors: Errors; removable: boolean; onChange: (next: HrPerfScale) => void; onRemove: () => void }>) {
  const guide = scale.guide;
  const level = (at: number, patch: Partial<HrPerfScale["levels"][number]>) => onChange({ ...scale, levels: scale.levels.map((l, i) => (i === at ? { ...l, ...patch } : l)) });
  const resize = (levels: HrPerfScale["levels"], at: number, adding: boolean) => {
    let next = guide;
    if (guide) next = adding ? [...guide, 0] : guide.filter((_, i) => i !== at);
    onChange({ ...scale, levels, guide: next });
  };
  return (
    <div className="grid min-w-0 gap-2 rounded-lg border border-border p-3">
      <div className="flex min-w-0 flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1">
          <HrField label={`Scale ${index + 1} name`} required error={errors[`scales.${index}.name`]}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={60} value={scale.name} onChange={(e) => onChange({ ...scale, name: e.target.value })} />}</HrField>
        </div>
        {scale.archived && <Badge variant="muted">Archived</Badge>}
        <Button type="button" variant="ghost" className="min-h-[44px]" onClick={() => onChange({ ...scale, archived: !scale.archived })}>{scale.archived ? "Use again" : "Archive"}</Button>
        {removable && <Button type="button" variant="ghost" className="min-h-[44px]" onClick={onRemove}>Remove</Button>}
      </div>
      <ol aria-label={`Levels of ${scale.name}`} className="grid min-w-0 gap-2">
        {scale.levels.map((l, i) => (
          <li key={i} className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="w-6 text-sm font-semibold tabular-nums">{i + 1}</span>
            <Input aria-label={`Level ${i + 1} name`} className="min-h-[44px] min-w-0 flex-1 basis-32" maxLength={40} value={l.label} onChange={(e) => level(i, { label: e.target.value })} />
            <Input aria-label={`Level ${i + 1} meaning`} className="min-h-[44px] min-w-0 flex-[2] basis-48" maxLength={200} value={l.description} onChange={(e) => level(i, { description: e.target.value })} />
            {guide && (
              <Input aria-label={`Guide percent for level ${i + 1}`} className="min-h-[44px] w-20" type="number" min={0} max={100} value={guide[i] ?? 0} onChange={(e) => onChange({ ...scale, guide: guide.map((g, at) => (at === i ? Math.round(Number(e.target.value) || 0) : g)) })} />
            )}
            <Button type="button" variant="ghost" className="min-h-[44px] min-w-[44px] px-0" aria-label={`Remove level ${i + 1}`} disabled={scale.levels.length <= HR_PERF_LEVELS.min} onClick={() => resize(scale.levels.filter((_, at) => at !== i), i, false)}>
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            </Button>
          </li>
        ))}
      </ol>
      {(errors[`scales.${index}.levels`] || errors[`scales.${index}.guide`]) && <p role="alert" className="text-sm text-destructive">{errors[`scales.${index}.levels`] ?? errors[`scales.${index}.guide`]}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" className="min-h-[44px]" disabled={scale.levels.length >= HR_PERF_LEVELS.max} onClick={() => resize([...scale.levels, { label: "", description: "" }], scale.levels.length, true)}>Add a level</Button>
        <div className="flex min-h-[44px] items-center gap-3">
          <Checkbox id={`perf-guide-${scale.id}`} checked={guide !== null} onCheckedChange={(v) => onChange({ ...scale, guide: v === true ? scale.levels.map((_, i) => (i === 0 ? 100 : 0)) : null })} />
          <Label htmlFor={`perf-guide-${scale.id}`}>Guide for calibration (% of people per level)</Label>
        </div>
      </div>
    </div>
  );
}

const without = (all: readonly string[], id: string) => all.filter((x) => x !== id);
const withGrade = (all: readonly string[], id: string, on: boolean) => (on ? [...all, id] : without(all, id));

function Competencies({ value, grades, stored, errors, onChange }: Readonly<{ value: HrPerfCompetency[]; grades: HrPerfSettingsView["grades"]; stored: HrPerfCompetency[]; errors: Errors; onChange: (next: HrPerfCompetency[]) => void }>) {
  const patch = (id: string, change: Partial<HrPerfCompetency>) => onChange(value.map((c) => (c.id === id ? { ...c, ...change } : c)));
  return (
    <section aria-label="Competencies" {...revealProps(1, HR_CARD_CLASS)}>
      <h3 className="text-sm font-semibold">Competencies</h3>
      <p className="text-xs text-muted-foreground">Without a grade chosen, a competency applies to everyone.</p>
      {value.map((c, i) => (
        <div key={c.id} className="grid min-w-0 gap-2 rounded-lg border border-border p-3">
          <div className="flex min-w-0 flex-wrap items-end gap-2">
            <div className="min-w-0 flex-1">
              <HrField label={`Competency ${i + 1}`} required error={errors[`competencies.${i}.name`]}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={80} value={c.name} onChange={(e) => patch(c.id, { name: e.target.value })} />}</HrField>
            </div>
            {c.archived && <Badge variant="muted">Archived</Badge>}
            <Button type="button" variant="ghost" className="min-h-[44px]" aria-label={`${c.archived ? "Use again" : "Archive"}: ${c.name}`} onClick={() => patch(c.id, { archived: !c.archived })}>{c.archived ? "Use again" : "Archive"}</Button>
            {!stored.some((s) => s.id === c.id) && <Button type="button" variant="ghost" className="min-h-[44px]" aria-label={`Remove ${c.name}`} onClick={() => onChange(value.filter((x) => x.id !== c.id))}>Remove</Button>}
          </div>
          <HrField label={`Description of competency ${i + 1}`}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={500} value={c.description} onChange={(e) => patch(c.id, { description: e.target.value })} />}</HrField>
          {grades.length > 0 && (
            <fieldset className="flex min-w-0 flex-wrap gap-x-5">
              <legend className="text-xs text-muted-foreground">Grades</legend>
              {grades.map((g) => (
                <div key={g.id} className="flex min-h-[44px] items-center gap-2">
                  <Checkbox id={`perf-${c.id}-${g.id}`} checked={c.gradeIds.includes(g.id)} onCheckedChange={(v) => patch(c.id, { gradeIds: withGrade(c.gradeIds, g.id, v === true) })} />
                  <Label htmlFor={`perf-${c.id}-${g.id}`}>{g.name}</Label>
                </div>
              ))}
            </fieldset>
          )}
        </div>
      ))}
      {errors.competencies && <p role="alert" className="text-sm text-destructive">{errors.competencies}</p>}
      <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={value.length >= 60} onClick={() => onChange([...value, { id: newItemId(), name: "", description: "", archived: false, gradeIds: [] }])}>
        <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
        Add a competency
      </Button>
    </section>
  );
}
