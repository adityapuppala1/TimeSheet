/**
 * A new or draft cycle on one screen, filled with the usual dates so that most companies change nothing. Peer
 * feedback and calibration are under "More". Before opening, the server says who is included; that number is sent
 * back, so a cycle never opens for a list nobody saw.
 */
import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Save, Users } from "lucide-react";
import { useState } from "react";
import {
  HR_PERF_PEER_MIN,
  HR_PERF_STEP_LABELS,
  hrPerfCycleInputSchema,
  type HrPerfCycleInput,
  type HrPerfCycleOptions,
  type HrPerfCyclePreview,
  type HrPerfCycleView,
  type HrPerfStep
} from "@timesheet/shared";
import { EMPLOYMENT_TYPE_OPTIONS } from "../../lib/employment-type";
import { fieldErrors } from "../../lib/hr-organisation";
import { hrPerfApi, refreshPerf } from "../../services/hr-perf-api";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import { toast } from "../ui/toaster";
import { HrSearchPicker, type Picked } from "../people/HrSearchPicker";
import { HrConfirmDialog, HrField, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { PerfCard, PerfProblem, useAction } from "./HrPerfParts";
import { ActionBar } from "../phone/hire/HireActs";

type Errors = Record<string, string>;
type Names = Record<string, string>;
type Learn = (...people: Picked[]) => void;
type Phases = HrPerfCycleInput["phases"];
type Set = (patch: Partial<HrPerfCycleInput>) => void;

export function HrCycleForm({ options, saved, onSaved, reload }: Readonly<{ options: HrPerfCycleOptions; saved: HrPerfCycleView | null; onSaved: (view: HrPerfCycleView) => void; reload?: () => unknown }>) {
  const qc = useQueryClient();
  const start = saved?.cycle ?? options.defaults;
  const [d, setD] = useState<HrPerfCycleInput>(start);
  const [errors, setErrors] = useState<Errors>({});
  const [preview, setPreview] = useState<HrPerfCyclePreview | null>(null);
  const [confirming, setConfirming] = useState(false);
  // Who the ids in the cycle are: from the server, and whoever is picked here.
  const [names, setNames] = useState<Names>(() => Object.fromEntries((saved?.names ?? []).map((n) => [n.id, n.name])));
  const learn = (...people: Picked[]) => setNames((now) => ({ ...now, ...Object.fromEntries(people.map((p) => [p.id, p.name])) }));
  const action = useAction();
  const set: Set = (patch) => {
    setD((now) => ({ ...now, ...patch }));
    setPreview(null);
  };
  const dirty = !saved || JSON.stringify(d) !== JSON.stringify(start);

  const valid = (): HrPerfCycleInput | null => {
    const parsed = hrPerfCycleInputSchema.safeParse(d);
    setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
    return parsed.success ? parsed.data : null;
  };
  const save = () => {
    const input = valid();
    if (!input) return;
    action.run(
      () => (saved ? hrPerfApi.saveCycle(saved.id, saved.version, input) : hrPerfApi.createCycle(input)),
      (view) => {
        toast.success("Draft saved");
        refreshPerf(qc);
        onSaved(view);
      }
    );
  };
  const check = (then?: (found: HrPerfCyclePreview) => void) => {
    const input = valid();
    if (!input) return;
    action.run(
      () => hrPerfApi.preview(input),
      (found) => {
        setPreview(found);
        then?.(found);
      }
    );
  };
  const open = () => {
    if (!saved || !preview) return;
    setConfirming(false);
    action.run(
      () => hrPerfApi.openCycle(saved.id, saved.version, preview.people),
      (view) => {
        toast.success("Cycle opened");
        refreshPerf(qc);
        onSaved(view);
      }
    );
  };
  const scale = options.scales.find((s) => s.id === d.scaleId);
  const weightless = d.goalsWeight === 0;

  return (
    <div className="grid min-w-0 gap-4">
      <PerfCard title="Cycle">
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-3">
          <HrField label="Name" required error={errors.name}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={80} value={d.name} onChange={(e) => set({ name: e.target.value })} />}</HrField>
          <Day label="Period starts" value={d.periodStart} error={errors.periodStart} onChange={(periodStart) => set({ periodStart })} />
          <Day label="Period ends" value={d.periodEnd} error={errors.periodEnd} onChange={(periodEnd) => set({ periodEnd })} />
          <HrField label="Rating scale" required>
            {(p) => (
              <select {...p} className={HR_SELECT_CLASS} value={d.scaleId} onChange={(e) => set({ scaleId: e.target.value })}>
                {options.scales.filter((s) => !s.archived || s.id === d.scaleId).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            )}
          </HrField>
          <HrField label="Goals count for (%)" required error={errors.goalsWeight} help={scale ? `${scale.levels.length} levels` : undefined}>
            {(p) => (
              <Input
                {...p}
                className="min-h-[44px]"
                type="number"
                inputMode="numeric"
                min={0}
                max={100}
                value={d.goalsWeight}
                onChange={(e) => {
                  const goalsWeight = Math.min(100, Math.max(0, Math.round(Number(e.target.value) || 0)));
                  const goals = goalsWeight === 0 ? null : (d.phases.GOALS ?? options.defaults.phases.GOALS ?? { startsOn: d.periodStart, dueOn: d.periodStart });
                  set({ goalsWeight, competenciesWeight: 100 - goalsWeight, phases: { ...d.phases, GOALS: goals } });
                }}
              />
            )}
          </HrField>
          <HrField label="Competencies count for (%)" error={errors.competenciesWeight}>{(p) => <Input {...p} className="min-h-[44px]" readOnly value={d.competenciesWeight} />}</HrField>
        </div>
      </PerfCard>

      <PerfCard title="Who is in it" index={1}>
        <Audience d={d} options={options} set={set} errors={errors} names={names} learn={learn} />
        <NamedReviewers d={d} set={set} names={names} />
      </PerfCard>

      <PerfCard title="Dates" index={2}>
        {!weightless && <PhaseDates step="GOALS" phases={d.phases} errors={errors} set={set} />}
        <PhaseSwitch step="SELF" label="People review themselves" phases={d.phases} set={set} fallback={options.defaults.phases.SELF!} />
        <PhaseDates step="SELF" phases={d.phases} errors={errors} set={set} />
        <PhaseDates step="REVIEW" phases={d.phases} errors={errors} set={set} />
        <Day label="Publishing planned for" value={d.publishOn} error={errors.publishOn} onChange={(publishOn) => set({ publishOn })} />
      </PerfCard>

      <details className="group min-w-0 rounded-xl border border-border bg-card p-3 shadow-xs sm:p-4">
        <summary className="focus-ring flex min-h-[44px] cursor-pointer items-center justify-between gap-2 rounded-sm text-sm font-semibold">
          More
          <ChevronDown className="h-4 w-4 text-muted-foreground group-open:rotate-180" aria-hidden="true" />
        </summary>
        <div className="grid min-w-0 gap-3 pt-2">
          {!options.advanced && <p className="text-sm text-muted-foreground">Peer feedback and calibration are part of the Enterprise plan.</p>}
          <More d={d} set={set} errors={errors} advanced={options.advanced} />
        </div>
      </details>

      {preview && <Preview preview={preview} d={d} set={set} names={names} learn={learn} />}
      {Object.keys(errors).length > 0 && <p role="alert" className="text-sm text-destructive">{Object.values(errors)[0]}</p>}
      <PerfProblem problem={action.problem} stale={action.stale} onReload={reload} />
      <ActionBar className="flex flex-wrap items-center justify-end gap-2">
        <Button type="button" variant="outline" className="min-h-[44px]" disabled={action.busy} onClick={() => check()}>
          <Users className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Check who is included
        </Button>
        <Button type="button" variant={saved ? "outline" : "default"} className="min-h-[44px]" disabled={action.busy || !dirty} onClick={save}>
          <Save className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Save draft
        </Button>
        {saved?.can.open && (
          <Button type="button" className="min-h-[44px]" disabled={action.busy || dirty} onClick={() => check((found) => found.people > 0 && setConfirming(true))}>Open cycle</Button>
        )}
      </ActionBar>
      <HrConfirmDialog
        open={confirming}
        title={`Open for ${preview?.people ?? 0} ${preview?.people === 1 ? "person" : "people"}?`}
        body="Each person gets a goal sheet and a reviewer. After opening, only the name and dates can change."
        action="Open cycle"
        onClose={() => setConfirming(false)}
        onConfirm={open}
      />
    </div>
  );
}

function Day({ label, value, error, onChange }: Readonly<{ label: string; value: string; error?: string; onChange: (next: string) => void }>) {
  return <HrField label={label} required error={error}>{(p) => <Input {...p} className="min-h-[44px]" type="date" value={value} onChange={(e) => onChange(e.target.value)} />}</HrField>;
}

export function PhaseDates({ step, phases, errors, set }: Readonly<{ step: HrPerfStep; phases: Phases; errors: Errors; set: (patch: { phases: Phases }) => void }>) {
  const at = phases[step];
  if (!at) return null;
  const patch = (change: Partial<{ startsOn: string; dueOn: string }>) => set({ phases: { ...phases, [step]: { ...at, ...change } } });
  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
      <Day label={`${HR_PERF_STEP_LABELS[step]} ${step === "GOALS" ? "start" : "starts"}`} value={at.startsOn} error={errors[`phases.${step}.startsOn`]} onChange={(startsOn) => patch({ startsOn })} />
      <Day label={`${HR_PERF_STEP_LABELS[step]} due`} value={at.dueOn} error={errors[`phases.${step}.dueOn`]} onChange={(dueOn) => patch({ dueOn })} />
    </div>
  );
}

function PhaseSwitch({ step, label, phases, set, fallback, disabled, also }: Readonly<{ step: "SELF" | "PEER" | "CALIBRATION"; label: string; phases: Phases; set: Set; fallback: { startsOn: string; dueOn: string }; disabled?: boolean; also?: (on: boolean) => Partial<HrPerfCycleInput> }>) {
  const id = `perf-phase-${step}`;
  return (
    <div className="flex min-h-[44px] items-center gap-3">
      <Switch id={id} disabled={disabled} checked={phases[step] !== null} onCheckedChange={(on) => set({ phases: { ...phases, [step]: on ? fallback : null }, ...also?.(on) })} />
      <Label htmlFor={id}>{label}</Label>
    </div>
  );
}

function More({ d, set, errors, advanced }: Readonly<{ d: HrPerfCycleInput; set: Set; errors: Errors; advanced: boolean }>) {
  const before = new Date(Date.parse(`${d.phases.REVIEW.dueOn}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const peer = d.peer;
  return (
    <>
      <PhaseSwitch step="PEER" label="Peer feedback" phases={d.phases} set={set} disabled={!advanced && d.phases.PEER === null} fallback={{ startsOn: d.phases.REVIEW.startsOn < before ? d.phases.REVIEW.startsOn : before, dueOn: before }} also={(on) => ({ peer: on ? { anonymous: true, minimum: HR_PERF_PEER_MIN.default, sharedWithPerson: false } : null })} />
      <PhaseDates step="PEER" phases={d.phases} errors={errors} set={set} />
      {peer && (
        <div className="grid gap-2">
          <Toggle id="perf-anonymous" label="Anonymous" checked={peer.anonymous} onChange={(anonymous) => set({ peer: { ...peer, anonymous } })} />
          {peer.anonymous && (
            <HrField label="Fewest answers before any is shown" required error={errors["peer.minimum"]}>
              {(p) => <Input {...p} className="min-h-[44px] sm:w-32" type="number" min={HR_PERF_PEER_MIN.min} max={HR_PERF_PEER_MIN.max} value={peer.minimum} onChange={(e) => set({ peer: { ...peer, minimum: Math.round(Number(e.target.value) || 0) } })} />}
            </HrField>
          )}
          <Toggle id="perf-shared" label="The person reads it with their result" checked={peer.sharedWithPerson} onChange={(sharedWithPerson) => set({ peer: { ...peer, sharedWithPerson } })} />
        </div>
      )}
      <PhaseSwitch step="CALIBRATION" label="Calibration" phases={d.phases} set={set} disabled={!advanced && d.phases.CALIBRATION === null} fallback={{ startsOn: d.phases.REVIEW.dueOn, dueOn: d.publishOn }} />
      <PhaseDates step="CALIBRATION" phases={d.phases} errors={errors} set={set} />
    </>
  );
}

function Toggle({ id, label, checked, onChange }: Readonly<{ id: string; label: string; checked: boolean; onChange: (next: boolean) => void }>) {
  return (
    <div className="flex min-h-[44px] items-center gap-3">
      <Checkbox id={id} checked={checked} onCheckedChange={(v) => onChange(v === true)} />
      <Label htmlFor={id}>{label}</Label>
    </div>
  );
}

function Audience({ d, options, set, errors, names, learn }: Readonly<{ d: HrPerfCycleInput; options: HrPerfCycleOptions; set: Set; errors: Errors; names: Names; learn: Learn }>) {
  const audience = (patch: Partial<HrPerfCycleInput["audience"]>) => set({ audience: { ...d.audience, ...patch } });
  const toggle = <T,>(list: readonly T[], item: T, on: boolean) => (on ? [...list, item] : list.filter((x) => x !== item));
  return (
    <div className="grid min-w-0 gap-3">
      <fieldset className="grid min-w-0 gap-1">
        <legend className="text-sm font-medium">Departments</legend>
        <p className="text-xs text-muted-foreground">Choose none for the whole company. A department brings its sub-departments.</p>
        <div className="grid min-w-0 grid-cols-1 gap-x-4 sm:grid-cols-2 lg:grid-cols-3">
          {options.departments.map((x) => <Toggle key={x.id} id={`perf-dept-${x.id}`} label={x.name} checked={d.audience.departmentIds.includes(x.id)} onChange={(on) => audience({ departmentIds: toggle(d.audience.departmentIds, x.id, on) })} />)}
        </div>
      </fieldset>
      <fieldset className="grid min-w-0 gap-1">
        <legend className="text-sm font-medium">Employment types</legend>
        <div className="flex flex-wrap gap-x-5">
          {EMPLOYMENT_TYPE_OPTIONS.map(([value, label]) => <Toggle key={value} id={`perf-type-${value}`} label={label} checked={(d.audience.employmentTypes as string[]).includes(value)} onChange={(on) => audience({ employmentTypes: toggle(d.audience.employmentTypes as string[], value, on) as HrPerfCycleInput["audience"]["employmentTypes"] })} />)}
        </div>
        {errors["audience.employmentTypes"] && <p role="alert" className="text-sm text-destructive">{errors["audience.employmentTypes"]}</p>}
      </fieldset>
      <HrField label="Only people who joined by" help="Leave empty to include everyone.">{(p) => <Input {...p} className="min-h-[44px] sm:w-52" type="date" value={d.audience.joinedBy ?? ""} onChange={(e) => audience({ joinedBy: e.target.value || null })} />}</HrField>
      <HrSearchPicker
        label="Leave somebody out by name"
        value={null}
        onChange={(person: Picked | null) => {
          if (!person || d.audience.excludeIds.includes(person.id)) return;
          learn(person);
          audience({ excludeIds: [...d.audience.excludeIds, person.id] });
        }}
        search={hrPerfApi.people}
        searchKey="perf-people"
      />
      {d.audience.excludeIds.length > 0 && (
        <ul aria-label="Left out by name" className="flex min-w-0 flex-wrap gap-2">
          {d.audience.excludeIds.map((id, i) => {
            const name = names[id] ?? `Person ${i + 1}`;
            return (
              <li key={id}>
                <Button type="button" variant="outline" className="min-h-[44px]" aria-label={`Include ${name} again`} onClick={() => audience({ excludeIds: d.audience.excludeIds.filter((x) => x !== id) })}>{`${name} ×`}</Button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function NamedReviewers({ d, set, names }: Readonly<{ d: HrPerfCycleInput; set: Set; names: Names }>) {
  if (d.reviewers.length === 0) return null;
  return (
    <fieldset className="grid min-w-0 gap-1">
      <legend className="text-sm font-medium">Reviewers you named</legend>
      <ul aria-label="Reviewers you named" className="grid min-w-0 gap-1">
        {d.reviewers.map((r, i) => {
          const person = names[r.personId] ?? `Person ${i + 1}`;
          const reviewer = names[r.reviewerId] ?? "a named reviewer";
          return (
            <li key={r.personId} className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-sm">
              <span className="min-w-0 break-words">{`${person}, reviewed by ${reviewer}`}</span>
              <Button type="button" variant="ghost" className="min-h-[44px]" aria-label={`Remove the reviewer named for ${person}`} onClick={() => set({ reviewers: d.reviewers.filter((x) => x !== r) })}>Remove</Button>
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}

function Preview({ preview, d, set, names, learn }: Readonly<{ preview: HrPerfCyclePreview; d: HrPerfCycleInput; set: Set; names: Names; learn: Learn }>) {
  const chosen = (personId: string): Picked | null => {
    const id = d.reviewers.find((r) => r.personId === personId)?.reviewerId;
    return id ? { id, name: names[id] ?? "A named reviewer" } : null;
  };
  const name = (person: Picked, reviewer: Picked | null) => {
    const personId = person.id;
    if (reviewer) learn(person, reviewer);
    const others = d.reviewers.filter((r) => r.personId !== personId);
    set({ reviewers: reviewer ? [...others, { personId, reviewerId: reviewer.id }] : others });
  };
  return (
    <PerfCard title="Who is included">
      <p className="text-3xl font-extrabold tabular-nums">{preview.people}</p>
      <p className="text-xs text-muted-foreground">{`${preview.people === 1 ? "person" : "people"}, each with a reviewer`}</p>
      {preview.noCompetencies > 0 && <p className="text-sm">{`${preview.noCompetencies} have no competencies: goals make up their whole score.`}</p>}
      {preview.inAnotherCycle > 0 && <p className="text-sm">{`${preview.inAnotherCycle} are already in another open cycle for this period.`}</p>}
      {preview.noReviewerTotal > 0 && (
        <div className="grid min-w-0 gap-2">
          <p className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm">{`${preview.noReviewerTotal} have no manager and are left out. Name a reviewer to include them.`}</p>
          <ul className="grid min-w-0 gap-2">
            {preview.noReviewer.map((person) => (
              <li key={person.id}>
                <HrSearchPicker label={`Reviewer for ${person.name}`} value={chosen(person.id)} onChange={(r) => name(person, r)} search={async (q) => (await hrPerfApi.people(q)).filter((p) => p.id !== person.id)} searchKey={`perf-reviewer-${person.id}`} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {preview.reviewers.length > 0 && (
        <ul aria-label="Reviewers" className="grid gap-1 text-sm">
          {preview.reviewers.map((r) => (
            <li key={r.reviewer.id} className="flex min-w-0 justify-between gap-2">
              <span className="min-w-0 break-words">{r.reviewer.name}</span>
              <span className="tabular-nums text-muted-foreground">{r.people}</span>
            </li>
          ))}
        </ul>
      )}
    </PerfCard>
  );
}
