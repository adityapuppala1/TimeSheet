/** Interview rounds: of one job, or the defaults in the settings (where the job's own skills may be added). */
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { HR_INTERVIEW_MINUTES, HR_INTERVIEW_MODE_LABELS, HR_INTERVIEW_ROUNDS_MAX, HR_ROUND_SKILLS_MAX, hrInterviewModes, type HrInterviewMode } from "@timesheet/shared";
import { moveItem, newItemId } from "../../lib/hr-hiring";
import { HrField, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { HrSkillsInput } from "./HrSkillsInput";

export interface RoundDraft {
  id: string;
  name: string;
  mode: HrInterviewMode;
  minutes: number;
  guidance: string;
  skills: string[];
  useJobSkills?: boolean;
}

interface Props<T extends RoundDraft> {
  rounds: T[];
  onChange: (next: T[]) => void;
  /** fieldErrors keys, already without the list's own prefix: "0.name". */
  errors: Record<string, string>;
  /** Rounds that have an interview: they can be changed, not removed. */
  used?: readonly string[];
  withJobSkills?: boolean;
  disabled?: boolean;
}

export function HrRoundsEditor<T extends RoundDraft>({ rounds, onChange, errors, used = [], withJobSkills = false, disabled = false }: Readonly<Props<T>>) {
  const patch = (index: number, change: Partial<RoundDraft>) => onChange(rounds.map((r, i) => (i === index ? { ...r, ...change } : r)));
  const add = () => onChange([...rounds, { id: newItemId(), name: "", mode: "VIDEO", minutes: HR_INTERVIEW_MINUTES.default, guidance: "", skills: [], ...(withJobSkills ? { useJobSkills: false } : {}) } as unknown as T]);
  return (
    <fieldset disabled={disabled} className="grid min-w-0 gap-3">
      {rounds.map((round, i) => {
        const label = `Round ${i + 1}`;
        const inUse = used.includes(round.id);
        return (
          <div key={round.id} role="group" aria-label={label} className="grid min-w-0 grid-cols-1 gap-3 rounded-lg border border-border p-3">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">{label}</h3>
              <div className="flex gap-1">
                <Button type="button" variant="ghost" className="h-11 w-11 p-0" aria-label={`Move ${label} up`} disabled={i === 0} onClick={() => onChange(moveItem(rounds, i, -1))}><ArrowUp className="h-4 w-4" aria-hidden="true" /></Button>
                <Button type="button" variant="ghost" className="h-11 w-11 p-0" aria-label={`Move ${label} down`} disabled={i === rounds.length - 1} onClick={() => onChange(moveItem(rounds, i, 1))}><ArrowDown className="h-4 w-4" aria-hidden="true" /></Button>
                <Button type="button" variant="ghost" className="h-11 w-11 p-0" aria-label={`Remove ${label}`} disabled={inUse} onClick={() => onChange(rounds.filter((_, at) => at !== i))}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
              </div>
            </div>
            {inUse && <p className="text-xs text-muted-foreground">An interview uses this round, so it cannot be removed.</p>}
            <div className="grid min-w-0 gap-3 sm:grid-cols-3">
              <HrField label="Name" required error={errors[`${i}.name`]}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={60} value={round.name} onChange={(e) => patch(i, { name: e.target.value })} />}</HrField>
              <HrField label="How" required error={errors[`${i}.mode`]}>
                {(p) => (
                  <select {...p} className={HR_SELECT_CLASS} value={round.mode} onChange={(e) => patch(i, { mode: e.target.value as HrInterviewMode })}>
                    {hrInterviewModes.map((m) => <option key={m} value={m}>{HR_INTERVIEW_MODE_LABELS[m]}</option>)}
                  </select>
                )}
              </HrField>
              <HrField label="Minutes" required error={errors[`${i}.minutes`]}>{(p) => <Input {...p} className="min-h-[44px]" type="number" inputMode="numeric" min={HR_INTERVIEW_MINUTES.min} max={HR_INTERVIEW_MINUTES.max} value={Number.isNaN(round.minutes) ? "" : round.minutes} onChange={(e) => patch(i, { minutes: e.target.valueAsNumber })} />}</HrField>
            </div>
            <HrSkillsInput label="Skills to rate" required={!round.useJobSkills} value={round.skills} onChange={(skills) => patch(i, { skills: skills.slice(0, HR_ROUND_SKILLS_MAX) })} error={errors[`${i}.skills`]} />
            {withJobSkills && (
              <div className="flex min-h-[44px] items-center gap-3">
                <Checkbox id={`round-job-skills-${round.id}`} checked={Boolean(round.useJobSkills)} onCheckedChange={(v) => patch(i, { useJobSkills: v === true })} />
                <Label htmlFor={`round-job-skills-${round.id}`}>Also rate the job's must-have skills</Label>
              </div>
            )}
            <HrField label="Guidance for interviewers" error={errors[`${i}.guidance`]} help="The candidate never sees this.">{(p) => <Textarea {...p} rows={2} maxLength={1000} value={round.guidance} onChange={(e) => patch(i, { guidance: e.target.value })} />}</HrField>
          </div>
        );
      })}
      {errors[""] && <p role="alert" className="text-sm text-destructive">{errors[""]}</p>}
      <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={rounds.length >= HR_INTERVIEW_ROUNDS_MAX} onClick={add}>
        <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
        Add a round
      </Button>
    </fieldset>
  );
}
