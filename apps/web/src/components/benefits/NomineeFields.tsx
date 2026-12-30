/** Nominees and their shares, with the running total while typing. Used when choosing and when changing them later. */
import { Plus, Trash2 } from "lucide-react";
import { CircleAlert, CircleCheck } from "lucide-react";
import { HR_BENEFIT_NOMINEE_RELATION_LABELS, hrBenefitNomineeRelations, hrBenefitNomineeSchema, type HrBenefitNomineeInput, type HrBenefitNomineeRelation } from "@timesheet/shared";
import { fieldErrors } from "../../lib/hr-organisation";
import { EMPTY_NOMINEE, isMinor, shareTotal } from "../../lib/hr-benefits";
import { HrField, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

/** What is wrong with each row, keyed "0.name"; empty when they can be sent. */
export function nomineeErrors(nominees: readonly HrBenefitNomineeInput[], today: string): Record<string, string> {
  const out: Record<string, string> = {};
  nominees.forEach((n, i) => {
    const parsed = hrBenefitNomineeSchema.safeParse(n);
    if (!parsed.success) for (const [field, message] of Object.entries(fieldErrors(parsed.error.issues))) out[`${i}.${field}`] = message;
    if (!n.bornOn) out[`${i}.bornOn`] = "Enter the birth date.";
    else if (n.bornOn > today) out[`${i}.bornOn`] = "Check the birth date.";
    if (isMinor(n.bornOn, today) && n.guardian.trim() === "") out[`${i}.guardian`] = "Name a guardian for a nominee under 18.";
  });
  return out;
}
export function nomineesProblem(nominees: readonly HrBenefitNomineeInput[], today: string): string | null {
  if (nominees.length === 0) return "Name at least one nominee.";
  if (Object.keys(nomineeErrors(nominees, today)).length > 0) return "Check the marked fields.";
  return shareTotal(nominees.map((n) => n.share)).complete ? null : "The shares must add up to exactly 100%.";
}

interface Props {
  nominees: HrBenefitNomineeInput[];
  today: string;
  errors: Record<string, string>;
  onChange: (nominees: HrBenefitNomineeInput[]) => void;
}
export function NomineeFields({ nominees, today, errors, onChange }: Readonly<Props>) {
  const set = (i: number, patch: Partial<HrBenefitNomineeInput>) => onChange(nominees.map((n, at) => (at === i ? { ...n, ...patch } : n)));
  const total = shareTotal(nominees.map((n) => n.share));
  const Icon = total.complete ? CircleCheck : CircleAlert;
  return (
    <div className="grid min-w-0 gap-3">
      <p className="text-sm text-muted-foreground">Who receives the money. The shares must add up to exactly 100%.</p>
      {nominees.map((n, i) => (
        // Rows have no identity of their own: they are added and removed at the person's hand only.
        <fieldset key={i} className="grid min-w-0 gap-3 rounded-lg border border-border p-3">
          <legend className="px-1 text-sm font-medium">{`Nominee ${i + 1}`}</legend>
          <HrField label="Name" required error={errors[`${i}.name`]}>{(p) => <Input {...p} autoComplete="off" maxLength={120} value={n.name} onChange={(e) => set(i, { name: e.target.value })} />}</HrField>
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <HrField label="Relation" required>
              {(p) => (
                <select {...p} className={HR_SELECT_CLASS} value={n.relation} onChange={(e) => set(i, { relation: e.target.value as HrBenefitNomineeRelation })}>
                  {hrBenefitNomineeRelations.map((r) => <option key={r} value={r}>{HR_BENEFIT_NOMINEE_RELATION_LABELS[r]}</option>)}
                </select>
              )}
            </HrField>
            <HrField label="Share, in %" required error={errors[`${i}.share`]}>{(p) => <Input {...p} inputMode="decimal" maxLength={6} value={n.share} onChange={(e) => set(i, { share: e.target.value })} />}</HrField>
          </div>
          <HrField label="Birth date" required error={errors[`${i}.bornOn`]}>{(p) => <Input {...p} type="date" min="1880-01-01" max={today} value={n.bornOn} onChange={(e) => set(i, { bornOn: e.target.value })} />}</HrField>
          {(isMinor(n.bornOn, today) || n.guardian !== "") && (
            <HrField label="Guardian" required={isMinor(n.bornOn, today)} error={errors[`${i}.guardian`]} help="Who receives it while the nominee is under 18.">{(p) => <Input {...p} autoComplete="off" maxLength={120} value={n.guardian} onChange={(e) => set(i, { guardian: e.target.value })} />}</HrField>
          )}
          <Button type="button" variant="ghost" className="min-h-[44px] justify-self-start" aria-label={`Remove nominee ${i + 1}`} onClick={() => onChange(nominees.filter((_, at) => at !== i))}><Trash2 className="mr-1.5 h-4 w-4" aria-hidden="true" />Remove</Button>
        </fieldset>
      ))}
      <p role="status" className={`flex items-start gap-2 rounded-lg border p-3 text-sm font-medium ${total.complete ? "border-success/40 bg-success/10" : "border-warning/50 bg-warning/10"}`}>
        <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        {total.text}
      </p>
      {nominees.length < 10 && <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" onClick={() => onChange([...nominees, { ...EMPTY_NOMINEE, share: nominees.length === 0 ? "100" : "" }])}><Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />Add nominee</Button>}
    </div>
  );
}
