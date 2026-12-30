/** A plan: what it is, whom it may cover, and who may choose it. About a plan, never about a person. */
import { useId, useState } from "react";
import { HR_BENEFIT_KIND_LABELS, HR_BENEFIT_LEVEL_LABELS, HR_BENEFIT_NO_MEDICAL_NOTE, HR_BENEFIT_RELATION_LABELS, hrBenefitKinds, hrBenefitLevels, hrBenefitPlanSchema, hrBenefitRelations, type HrBenefitKind, type HrBenefitPlanInput, type HrBenefitPlans, type HrBenefitPlanView } from "@timesheet/shared";
import { fieldErrors } from "../../lib/hr-organisation";
import { hrBenefitsApi } from "../../services/hr-benefits-api";
import { useHrWrite } from "../joining/use-hr-write";
import { HrToggleRow } from "../people/HrSupportSettingsShared";
import { HrField, HR_SELECT_CLASS, HrReadOnlyNote, HrSheetForm } from "../people/hr-org-ui";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";

const BLANK: HrBenefitPlanInput = { kind: "HEALTH", name: "", insurer: "", policyNumber: "", summary: "", claimHelp: "", claimLink: "", claimPhone: "", levels: ["SELF"], relations: [], maxCovered: 0, needsNominees: false, rules: { departmentIds: [], siteIds: [], gradeIds: [], employmentTypes: [], minServiceMonths: 0 } };
export const EMPLOYMENT_LABELS = { FULL_TIME: "Full time", PART_TIME: "Part time", CONTRACT: "Contract", INTERN: "Intern" } as const;
export const planInput = (p: HrBenefitPlanView): HrBenefitPlanInput => ({ kind: p.kind, name: p.name, insurer: p.insurer, policyNumber: p.policyNumber, summary: p.summary, claimHelp: p.claimHelp, claimLink: p.claimLink, claimPhone: p.claimPhone, levels: p.levels, relations: p.relations, maxCovered: p.maxCovered, needsNominees: p.needsNominees, rules: p.rules });

function Ticks<V extends string>({ legend, hint, options, chosen, onChange }: Readonly<{ legend: string; hint?: string; options: ReadonlyArray<readonly [V, string]>; chosen: readonly V[]; onChange: (chosen: V[]) => void }>) {
  if (options.length === 0) return null;
  return (
    <fieldset className="grid min-w-0 gap-1">
      <legend className="text-sm font-medium">{legend}</legend>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      <div className="grid min-w-0 sm:grid-cols-2">
        {options.map(([value, label]) => (
          <label key={value} className="flex min-h-[44px] min-w-0 cursor-pointer items-center gap-2 text-sm">
            <Checkbox checked={chosen.includes(value)} onCheckedChange={(v) => onChange(v === true ? [...chosen, value] : chosen.filter((x) => x !== value))} />
            <span className="min-w-0 break-words">{label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function PlanForm({ item, options, onClose, onSaved }: Readonly<{ item: HrBenefitPlanView | null; options: HrBenefitPlans["options"]; onClose: () => void; onSaved: (p: HrBenefitPlanView) => void }>) {
  const [d, setD] = useState<HrBenefitPlanInput>(() => (item ? planInput(item) : BLANK));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const write = useHrWrite<HrBenefitPlanView>("Could not save. Try again.");
  const nominees = useId();
  const set = (patch: Partial<HrBenefitPlanInput>) => setD((now) => ({ ...now, ...patch }));
  const rules = (patch: Partial<HrBenefitPlanInput["rules"]>) => setD((now) => ({ ...now, rules: { ...now.rules, ...patch } }));
  const family = d.levels.some((l) => l !== "SELF");
  const submit = () => {
    // Without a family level there is nobody to name.
    const parsed = hrBenefitPlanSchema.safeParse(family ? d : { ...d, relations: [], maxCovered: 0 });
    setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
    if (!parsed.success) return write.setProblem(parsed.error.issues[0]?.message ?? "Check the marked fields.");
    write.run(() => (item ? hrBenefitsApi.savePlan(item.id, item.version, parsed.data) : hrBenefitsApi.createPlan(parsed.data)), onSaved);
  };
  const text = (label: string, key: "insurer" | "policyNumber" | "claimPhone", max: number) => (
    <HrField label={label} error={errors[key]}>{(p) => <Input {...p} maxLength={max} value={d[key]} onChange={(e) => set({ [key]: e.target.value })} />}</HrField>
  );
  return (
    <HrSheetForm title={item ? "Edit plan" : "New plan"} description={item ? undefined : "You add its cost and documents next."} onClose={onClose} onSubmit={submit} saving={write.pending} problem={write.problem}>
      <HrReadOnlyNote>{HR_BENEFIT_NO_MEDICAL_NOTE}</HrReadOnlyNote>
      <HrField label="Kind" required help={item ? "The kind can't change." : undefined}>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} disabled={item !== null} value={d.kind} onChange={(e) => set({ kind: e.target.value as HrBenefitKind })}>
            {hrBenefitKinds.map((k) => <option key={k} value={k}>{HR_BENEFIT_KIND_LABELS[k]}</option>)}
          </select>
        )}
      </HrField>
      <HrField label="Name" required error={errors.name}>{(p) => <Input {...p} maxLength={120} value={d.name} onChange={(e) => set({ name: e.target.value })} />}</HrField>
      {text("Insurer or provider", "insurer", 120)}
      {text("Policy number", "policyNumber", 80)}
      <HrField label="What it gives" error={errors.summary}>{(p) => <Textarea {...p} rows={3} maxLength={4000} value={d.summary} onChange={(e) => set({ summary: e.target.value })} />}</HrField>
      <HrField label="How to claim" error={errors.claimHelp}>{(p) => <Textarea {...p} rows={3} maxLength={4000} value={d.claimHelp} onChange={(e) => set({ claimHelp: e.target.value })} />}</HrField>
      <HrField label="Claim web address" error={errors.claimLink}>{(p) => <Input {...p} type="url" inputMode="url" placeholder="https://" maxLength={500} value={d.claimLink} onChange={(e) => set({ claimLink: e.target.value })} />}</HrField>
      {text("Claims phone", "claimPhone", 40)}
      <Ticks legend="Who it can cover" options={hrBenefitLevels.map((l) => [l, HR_BENEFIT_LEVEL_LABELS[l]] as const)} chosen={d.levels} onChange={(levels) => set({ levels })} />
      {errors.levels && <p role="alert" className="text-sm text-destructive">{errors.levels}</p>}
      {family && (
        <>
          <Ticks legend="Which family members" options={hrBenefitRelations.map((r) => [r, HR_BENEFIT_RELATION_LABELS[r]] as const)} chosen={d.relations} onChange={(relations) => set({ relations })} />
          {errors.relations && <p role="alert" className="text-sm text-destructive">{errors.relations}</p>}
          <HrField label="Family members on one cover, at most" required error={errors.maxCovered}>
            {(p) => <Input {...p} type="number" inputMode="numeric" min={1} max={12} value={d.maxCovered || ""} onChange={(e) => set({ maxCovered: Number(e.target.value) })} />}
          </HrField>
        </>
      )}
      <HrToggleRow id={nominees} label="Needs nominees" hint="People name who receives the money, with shares." checked={d.needsNominees} onChange={(needsNominees) => set({ needsNominees })} />
      <h3 className="border-b border-border pb-1 text-sm font-semibold">Who may choose it</h3>
      <p className="text-xs text-muted-foreground">Leave a list empty to include everybody. All rules must fit.</p>
      <Ticks legend="Departments" hint="Includes the departments under them." options={options.departments.map((o) => [o.id, o.name] as const)} chosen={d.rules.departmentIds} onChange={(departmentIds) => rules({ departmentIds })} />
      <Ticks legend="Sites" options={options.sites.map((o) => [o.id, o.name] as const)} chosen={d.rules.siteIds} onChange={(siteIds) => rules({ siteIds })} />
      <Ticks legend="Grades" options={options.grades.map((o) => [o.id, o.name] as const)} chosen={d.rules.gradeIds} onChange={(gradeIds) => rules({ gradeIds })} />
      <Ticks legend="Employment types" options={(Object.keys(EMPLOYMENT_LABELS) as Array<keyof typeof EMPLOYMENT_LABELS>).map((k) => [k, EMPLOYMENT_LABELS[k]] as const)} chosen={d.rules.employmentTypes} onChange={(employmentTypes) => rules({ employmentTypes })} />
      <HrField label="Months of service needed" error={errors.rules}>{(p) => <Input {...p} type="number" inputMode="numeric" min={0} max={120} value={d.rules.minServiceMonths} onChange={(e) => rules({ minServiceMonths: Number(e.target.value) })} />}</HrField>
    </HrSheetForm>
  );
}
